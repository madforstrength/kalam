// Kalam ASR worker: local speech recognition via Transformers.js.
//
// Engines (all 100% on-device):
//   - whisper turbo / base  — multilingual (~100 languages)
//   - parakeet (CTC 0.6B)   — English only, fastest, hallucination-free
//   - cohere transcribe     — 14 languages, top accuracy, heavy
// Optional cleanup stage: Gemma 4 E2B polishes the transcript (punctuation,
// casing, spoken self-corrections).
//
// Every load walks a fallback chain so a dictation always produces a
// transcript or a visible error — never a silent hang.

import {
  pipeline,
  env,
  AutoProcessor,
  Gemma4ForConditionalGeneration,
} from '@huggingface/transformers';

env.allowLocalModels = false;
// Serve the ONNX Runtime WASM binaries bundled with the extension instead of a CDN.
env.backends.onnx.wasm.wasmPaths = new URL('./ort/', self.location.href).href;
// Multi-threaded WASM when the extension pages are cross-origin isolated
// (COOP/COEP set in the manifest); single-threaded otherwise.
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated
  ? Math.min(4, self.navigator?.hardwareConcurrency || 1)
  : 1;

const MODELS = {
  turbo: 'onnx-community/whisper-large-v3-turbo',
  base: 'onnx-community/whisper-base',
  parakeet: 'onnx-community/parakeet-ctc-0.6b-ONNX',
  cohere: 'onnx-community/cohere-transcribe-03-2026-ONNX',
};
const CLEANER_MODEL = 'onnx-community/gemma-4-E2B-it-ONNX';

// Only Whisper-family pipelines accept language/task generation options.
const ACCEPTS_LANGUAGE = new Set([MODELS.turbo, MODELS.base]);

// Cohere Transcribe takes `language` too, but supports exactly these 14 and
// cannot auto-detect — unspecified language silently means English.
const COHERE_LANGS = new Set([
  'en', 'fr', 'de', 'es', 'it', 'pt', 'nl', 'pl', 'el', 'ar', 'ja', 'zh', 'vi', 'ko',
]);
let warnedCohereLang = false;

let asr = null;
let loading = null;
let currentKey = null; // config key ('auto' | 'turbo' | ...) the pipeline was built for
let currentModelId = null; // actual model id that loaded
let currentDevice = null;

let gemma = null; // { processor, model } — serves both STT and cleanup
let gemmaLoading = null;
let gemmaBroken = false;

const LANG_NAMES = {
  en: 'English', ar: 'Arabic', ur: 'Urdu', hi: 'Hindi', es: 'Spanish',
  fr: 'French', de: 'German', pt: 'Portuguese', zh: 'Chinese', ja: 'Japanese',
  tr: 'Turkish', ru: 'Russian',
};

// Serialize inferences (warm-up and real requests share ORT sessions).
let inferenceQueue = Promise.resolve();
function enqueue(fn) {
  const run = inferenceQueue.then(fn, fn);
  inferenceQueue = run.catch(() => {});
  return run;
}
const warmed = new Set();
// Model ids that have produced non-empty text at least once this session.
const succeeded = new Set();
// Set once Parakeet's WebGPU inference proves broken on this hardware; the
// q8 WASM path is the Node-verified reliable fallback.
let parakeetForceWasm = false;

async function detectHardware() {
  try {
    const adapter = self.navigator?.gpu
      ? await self.navigator.gpu.requestAdapter()
      : null;
    if (adapter) {
      return { device: 'webgpu', f16: adapter.features.has('shader-f16') };
    }
  } catch {}
  return { device: 'wasm', f16: false };
}

// Ordered list of (model, device, dtype) attempts. The first that loads wins.
function buildAttempts(config, hw) {
  const gpu = hw.device === 'webgpu';
  const turboGpu = {
    id: MODELS.turbo,
    device: 'webgpu',
    dtype: { encoder_model: hw.f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' },
  };
  const turboWasm = { id: MODELS.turbo, device: 'wasm', dtype: 'q8' };
  const baseGpu = { id: MODELS.base, device: 'webgpu', dtype: 'fp32' };
  const baseWasm = { id: MODELS.base, device: 'wasm', dtype: 'q8' };
  // CTC acoustic encoders break silently under 4-bit quantization on WebGPU
  // (empty transcripts, no error) — GPU requires fp16; quantized is CPU-only.
  const parakeetGpu = { id: MODELS.parakeet, device: 'webgpu', dtype: 'fp16' };
  const parakeetWasm = { id: MODELS.parakeet, device: 'wasm', dtype: 'q8' };
  const cohereGpu = { id: MODELS.cohere, device: 'webgpu', dtype: 'q4' };

  switch (config.model) {
    case 'turbo':
      return gpu ? [turboGpu, turboWasm, baseWasm] : [turboWasm, baseWasm];
    case 'parakeet':
      // CTC decodes fast even on CPU, so its own WASM build is a fine fallback.
      // fp16 GPU only on hardware with shader-f16, and only until it misbehaves.
      if (parakeetForceWasm) return [parakeetWasm];
      return gpu && hw.f16 ? [parakeetGpu, parakeetWasm] : [parakeetWasm];
    case 'cohere':
      // 2B params — only viable on GPU; fall back to whisper rather than
      // an unusably slow CPU run.
      return gpu ? [cohereGpu, baseWasm] : [baseWasm];
    case 'base':
      return gpu ? [baseGpu, baseWasm] : [baseWasm];
    default:
      // auto: turbo only on GPUs with f16 (without it the fp32 encoder is
      // huge and slow); otherwise base, GPU first. The background may have
      // already rewritten auto -> base based on measured performance.
      if (gpu) {
        return hw.f16 ? [turboGpu, baseGpu, baseWasm] : [baseGpu, baseWasm];
      }
      return [baseWasm];
  }
}

// Aggregate per-file progress into one overall percentage.
function makeProgressReporter(modelId) {
  const files = new Map();
  const pending = new Set();
  let lastSent = -1;
  let announcedCompiling = false;
  return (p) => {
    if (!p.file) return;
    if (p.status === 'initiate') {
      files.set(p.file, { loaded: 0, total: 0 });
      pending.add(p.file);
    } else if (p.status === 'progress') {
      files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
    } else if (p.status === 'done') {
      const f = files.get(p.file);
      if (f && f.total) f.loaded = f.total;
      pending.delete(p.file);
      // All files fetched: the silent phase that follows is session
      // creation / GPU compilation — tell the user so it doesn't look hung.
      if (!pending.size && files.size && !announcedCompiling) {
        announcedCompiling = true;
        self.postMessage({
          type: 'info',
          text: 'Download complete — preparing model (can take a minute)…',
        });
      }
    } else {
      return;
    }
    let loaded = 0;
    let total = 0;
    for (const f of files.values()) {
      loaded += f.loaded;
      total += f.total;
    }
    if (!total) return;
    const pct = Math.min(99, Math.round((loaded / total) * 100));
    if (pct !== lastSent) {
      lastSent = pct;
      self.postMessage({ type: 'progress', progress: pct, loaded, total, model: modelId });
    }
  };
}

function keyFor(config) {
  return config.model || 'auto';
}

function shortName(id) {
  if (id.includes('turbo')) return 'Whisper Turbo';
  if (id.includes('whisper')) return 'Whisper Base';
  if (id.includes('parakeet')) return 'Parakeet';
  if (id.includes('cohere')) return 'Cohere Transcribe';
  return id;
}

async function getPipeline(config) {
  if (asr && currentKey === keyFor(config)) return asr;
  if (loading) return loading;

  loading = (async () => {
    const hw = await detectHardware();
    const attempts = buildAttempts(config, hw);
    let lastErr = null;

    for (let i = 0; i < attempts.length; i++) {
      const a = attempts[i];
      try {
        const p = await pipeline('automatic-speech-recognition', a.id, {
          device: a.device,
          dtype: a.dtype,
          progress_callback: makeProgressReporter(a.id),
        });
        asr = p;
        currentKey = keyFor(config);
        currentModelId = a.id;
        currentDevice = a.device;
        self.postMessage({ type: 'ready', device: a.device, model: a.id });
        return p;
      } catch (err) {
        lastErr = err;
        console.warn(`[Kalam] ${a.id} on ${a.device} failed:`, err);
        if (i < attempts.length - 1) {
          const next = attempts[i + 1];
          self.postMessage({
            type: 'fallback',
            text: `Model failed on ${a.device === 'webgpu' ? 'GPU' : 'CPU'} — trying ${shortName(next.id)} on ${next.device === 'webgpu' ? 'GPU' : 'CPU'}…`,
          });
        }
      }
    }
    throw lastErr || new Error('No usable model/device combination found.');
  })();

  try {
    return await loading;
  } finally {
    loading = null;
  }
}

// ---------------------------------------------------------------------------
// Gemma 4 cleanup stage (opt-in)
// ---------------------------------------------------------------------------

const CLEANUP_SYSTEM_PROMPT = `You clean up dictation transcripts. Apply these rules:
1. Fix punctuation, capitalization, and obvious transcription artifacts.
2. Apply spoken self-corrections: "meet on Tuesday no wait Thursday" → "meet on Thursday".
3. Convert spoken punctuation and formatting commands into the characters they name, in any language. English: "comma" → ",", "period" or "full stop" → ".", "question mark" → "?", "exclamation mark" → "!", "colon" → ":", "semicolon" → ";", "hyphen" → "-", "apostrophe" → "'", "open quote"/"close quote" → '"', "new line" → line break, "new paragraph" → blank line. Arabic: "فاصلة" → "،", "نقطة" → ".", "علامة استفهام" → "؟", "سطر جديد" → line break, "فقرة جديدة" → blank line.
4. When the speaker enumerates items — "item number one… number two…", "first… second…", "bullet point…" — format them as a real list: each item on its own line, numbered ("1. ", "2. ") or bulleted ("- ") to match how it was spoken, with the spoken scaffolding removed ("item number one Bilal" → "1. Bilal").
5. Only treat words as commands when the speaker clearly means them as commands; "the Oxford comma is useful" keeps the word "comma".
6. Never add, remove, or reorder content beyond these rules. Keep the language of the transcript.
7. Output ONLY the cleaned text — no quotes, no commentary.

Example: "dear team comma new paragraph the meeting moved to tuesday period see you there exclamation mark"
becomes:
"Dear team,

The meeting moved to Tuesday. See you there!"

Example: "let's create a list period item number one bilal period number two john period number three smith"
becomes:
"Let's create a list:
1. Bilal
2. John
3. Smith"`;

async function getGemma() {
  if (gemma) return gemma;
  if (gemmaBroken) return null;
  if (gemmaLoading) return gemmaLoading;

  gemmaLoading = (async () => {
    const hw = await detectHardware();
    if (hw.device !== 'webgpu') {
      // 2B-parameter LLM on single/quad-thread WASM is not usable.
      gemmaBroken = true;
      self.postMessage({ type: 'info', text: 'Gemma 4 needs a GPU.' });
      return null;
    }
    try {
      const reporter = makeProgressReporter(CLEANER_MODEL);
      const processor = await AutoProcessor.from_pretrained(CLEANER_MODEL, {
        progress_callback: reporter,
      });
      const model = await Gemma4ForConditionalGeneration.from_pretrained(CLEANER_MODEL, {
        dtype: hw.f16 ? 'q4f16' : 'q4',
        device: 'webgpu',
        progress_callback: reporter,
      });
      gemma = { processor, model };
      self.postMessage({ type: 'cleaner-ready' });
      self.postMessage({ type: 'info', text: 'Gemma 4 ready.' });
      return gemma;
    } catch (err) {
      gemmaBroken = true;
      console.warn('[Kalam] Gemma 4 failed to load:', err);
      self.postMessage({ type: 'info', text: 'Gemma 4 failed to load.' });
      return null;
    }
  })();

  try {
    return await gemmaLoading;
  } finally {
    gemmaLoading = null;
  }
}

// One chat-style generation, optionally with an audio segment attached.
// Audio (when present) must come first in the content array per the model card.
async function gemmaGenerate(g, messages, audio) {
  const prompt = g.processor.apply_chat_template(messages, {
    enable_thinking: false,
    add_generation_prompt: true,
  });
  // Signature is (text, images, audio, options) — audio is the THIRD arg.
  const inputs = await g.processor(prompt, null, audio ?? null, {
    add_special_tokens: false,
  });
  const outputs = await g.model.generate({
    ...inputs,
    max_new_tokens: 512,
    do_sample: false,
  });
  const decoded = g.processor.batch_decode(
    outputs.slice(null, [inputs.input_ids.dims.at(-1), null]),
    { skip_special_tokens: true }
  );
  return (decoded[0] || '').trim();
}

async function gemmaTranscribeChunk(g, audioChunk, language) {
  const name = LANG_NAMES[language];
  const instruction = name
    ? `Transcribe the following speech segment in ${name} into ${name} text. Output only the transcription.`
    : 'Transcribe the following speech segment in its original language. Output only the transcription.';
  const messages = [
    {
      role: 'user',
      content: [{ type: 'audio' }, { type: 'text', text: instruction }],
    },
  ];
  return gemmaGenerate(g, messages, audioChunk);
}

async function cleanupText(rawText) {
  const g = await getGemma();
  if (!g) return rawText;
  try {
    // Text-only messages must use plain-string content — the chat template
    // runs string filters (trim) on it and chokes on the array form.
    const messages = [
      { role: 'system', content: CLEANUP_SYSTEM_PROMPT },
      { role: 'user', content: rawText },
    ];
    const cleaned = await enqueue(() => gemmaGenerate(g, messages, null));
    // Guard against a misbehaving generation: keep the raw transcript if the
    // "cleaned" text is empty or wildly different in length.
    if (!cleaned || cleaned.length < rawText.length / 3 || cleaned.length > rawText.length * 3) {
      return rawText;
    }
    return cleaned;
  } catch (err) {
    console.warn('[Kalam] Gemma cleanup failed:', err);
    return rawText;
  }
}

// Engines without built-in long-form support (Cohere) get manual chunking:
// ~28s windows with 1s overlap, transcribed sequentially and joined.
async function transcribeChunked(p, audio, options) {
  const CHUNK = 16000 * 28;
  const STEP = CHUNK - 16000;
  const parts = [];
  const total = Math.ceil((audio.length - CHUNK) / STEP) + 1;
  let n = 0;
  for (let s = 0; s < audio.length; s += STEP) {
    n++;
    if (total > 1) {
      self.postMessage({ type: 'info', text: `Transcribing… part ${n}/${total}` });
    }
    const piece = audio.slice(s, s + CHUNK);
    const out = await enqueue(() => p(piece, options));
    const t = (out.text || '').trim();
    if (t) parts.push(t);
    if (s + CHUNK >= audio.length) break;
  }
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// Message handling
// ---------------------------------------------------------------------------

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'preload') {
      if (m.config.model === 'gemma') {
        await getGemma();
        return;
      }
      const p = await getPipeline(m.config);
      // Warm up once per model while the user is still speaking: the first
      // inference pays shader compilation / session warm-up costs.
      const key = `${currentModelId}:${currentDevice}`;
      if (!warmed.has(key)) {
        warmed.add(key);
        self.postMessage({
          type: 'info',
          text: 'Optimizing model for this device (first run only)…',
        });
        enqueue(() =>
          p(new Float32Array(16000)).catch(() => {
            warmed.delete(key);
          })
        );
      }
      if (m.config.cleanup === 'on' || m.config.model === 'gemma') {
        getGemma(); // kick off the (large, one-time) load in parallel
      }
    } else if (m.type === 'preload-cleaner') {
      await getGemma();
    } else if (m.type === 'transcribe' && m.config.model === 'gemma') {
      // Gemma 4 as the STT engine: multimodal chat with audio attached,
      // 28s windows (the model caps audio at 30s per call).
      const g = await getGemma();
      if (!g) {
        self.postMessage({ type: 'error', error: 'Gemma 4 needs a GPU and failed to load.' });
        return;
      }
      const audioSec = m.audio.length / 16000;
      const t0 = performance.now();
      const CHUNK = 16000 * 28;
      const STEP = CHUNK - 16000;
      const parts = [];
      const total = m.audio.length > CHUNK ? Math.ceil((m.audio.length - CHUNK) / STEP) + 1 : 1;
      let n = 0;
      for (let s = 0; s < m.audio.length; s += STEP) {
        n++;
        if (total > 1) {
          self.postMessage({ type: 'info', text: `Transcribing… part ${n}/${total}` });
        }
        const piece = m.audio.slice(s, s + CHUNK);
        const t = await enqueue(() => gemmaTranscribeChunk(g, piece, m.config.language));
        if (t) parts.push(t);
        if (s + CHUNK >= m.audio.length) break;
      }
      self.postMessage({
        type: 'result',
        text: parts.join(' '),
        ms: Math.round(performance.now() - t0),
        audioSec: Math.round(audioSec * 10) / 10,
        device: 'webgpu',
        model: CLEANER_MODEL,
      });
    } else if (m.type === 'transcribe') {
      const p = await getPipeline(m.config);
      const isWhisper = ACCEPTS_LANGUAGE.has(currentModelId);
      const audioSec = m.audio.length / 16000;
      const options = {};
      if (isWhisper) {
        options.task = 'transcribe';
        if (m.config.language && m.config.language !== 'auto') {
          options.language = m.config.language;
        }
        // Whisper reads only the first 30s unless chunking is enabled.
        if (audioSec > 28) {
          options.chunk_length_s = 30;
          options.stride_length_s = 5;
        }
      } else if (currentModelId === MODELS.cohere) {
        // Seq2seq generation otherwise defaults to a ~20-token budget,
        // which truncates dictation to a single sentence. (Parakeet is CTC —
        // no generation options apply.)
        options.max_new_tokens = 1024;
        const lang = m.config.language;
        if (lang && lang !== 'auto' && COHERE_LANGS.has(lang)) {
          options.language = lang;
        } else if (!warnedCohereLang) {
          warnedCohereLang = true;
          self.postMessage({
            type: 'info',
            text:
              lang && lang !== 'auto'
                ? 'Cohere doesn’t support this language — transcribing as English. Use Whisper for it.'
                : 'Cohere can’t auto-detect language — defaulting to English. Pick a language in the popup.',
          });
        }
      }

      // Measure pure inference time, excluding time spent queued behind the
      // one-time warm-up run.
      let t0 = performance.now();
      let text = '';
      let inferErr = null;
      try {
        if (!isWhisper && audioSec > 30) {
          text = await transcribeChunked(p, m.audio, options);
        } else {
          const output = await enqueue(() => {
            t0 = performance.now();
            return p(m.audio, options);
          });
          text = (output.text || '').trim();
        }
      } catch (err) {
        inferErr = err;
      }
      let ms = Math.round(performance.now() - t0);

      // Parakeet fp16 can load on WebGPU yet still produce empty output or
      // inference errors on some GPUs. The q8 WASM path is verified good —
      // switch to it (sticky for the session) and retry the same audio.
      if (
        (inferErr || !text) &&
        audioSec >= 1 &&
        currentModelId === MODELS.parakeet &&
        currentDevice === 'webgpu'
      ) {
        console.warn('[Kalam] Parakeet WebGPU inference failed, retrying on WASM:', inferErr);
        self.postMessage({ type: 'info', text: 'Parakeet struggled on GPU — switching to CPU…' });
        parakeetForceWasm = true;
        asr = null;
        currentKey = null;
        const p2 = await getPipeline(m.config);
        const retry = await enqueue(() => {
          t0 = performance.now();
          return p2(m.audio, options);
        });
        text = (retry.text || '').trim();
        ms = Math.round(performance.now() - t0);
        inferErr = null;
      } else if (inferErr) {
        throw inferErr;
      }

      // Cohere's decoder can go stale after a generation: real audio starts
      // returning empty from the second call on. If an engine that already
      // worked suddenly returns nothing for >=1s of audio, rebuild the
      // pipeline once and retry.
      if (
        !text &&
        audioSec >= 1 &&
        currentModelId === MODELS.cohere &&
        succeeded.has(currentModelId)
      ) {
        self.postMessage({ type: 'info', text: 'Engine stalled — reloading model…' });
        asr = null;
        currentKey = null;
        warmed.delete(`${currentModelId}:${currentDevice}`);
        const p2 = await getPipeline(m.config);
        const retry = await enqueue(() => {
          t0 = performance.now();
          return p2(m.audio, options);
        });
        text = (retry.text || '').trim();
        ms = Math.round(performance.now() - t0);
      }
      if (text) succeeded.add(currentModelId);

      if (text && m.config.cleanup === 'on' && !gemmaBroken) {
        self.postMessage({ type: 'info', text: 'Polishing with Gemma 4…' });
        text = await cleanupText(text);
      }

      self.postMessage({
        type: 'result',
        text,
        ms,
        audioSec: Math.round(audioSec * 10) / 10,
        device: currentDevice,
        model: currentModelId,
      });
    }
  } catch (err) {
    self.postMessage({ type: 'error', error: String(err?.message || err) });
  }
};
