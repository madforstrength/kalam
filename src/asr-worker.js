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

import { pipeline, env } from '@huggingface/transformers';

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

let cleaner = null;
let cleanerLoading = null;
let cleanerBroken = false;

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
      // fp16 GPU only on hardware with shader-f16.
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

const CLEANUP_SYSTEM_PROMPT = [
  'You clean up dictation transcripts.',
  'Fix punctuation, capitalization, and obvious transcription artifacts.',
  'Apply spoken self-corrections (e.g. "no wait, I meant Tuesday" becomes just the corrected text).',
  'Never add, remove, or reorder content beyond that. Keep the language of the transcript.',
  'Output ONLY the cleaned text — no quotes, no commentary.',
].join(' ');

async function getCleaner() {
  if (cleaner) return cleaner;
  if (cleanerBroken) return null;
  if (cleanerLoading) return cleanerLoading;

  cleanerLoading = (async () => {
    const hw = await detectHardware();
    if (hw.device !== 'webgpu') {
      // 2B-parameter LLM on single/quad-thread WASM is not usable.
      cleanerBroken = true;
      self.postMessage({
        type: 'info',
        text: 'Gemma cleanup needs a GPU — transcripts will be inserted unpolished.',
      });
      return null;
    }
    try {
      const gen = await pipeline('text-generation', CLEANER_MODEL, {
        device: 'webgpu',
        dtype: hw.f16 ? 'q4f16' : 'q4',
        progress_callback: makeProgressReporter(CLEANER_MODEL),
      });
      cleaner = gen;
      self.postMessage({ type: 'cleaner-ready' });
      self.postMessage({ type: 'info', text: 'Gemma 4 cleanup ready.' });
      return gen;
    } catch (err) {
      cleanerBroken = true;
      console.warn('[Kalam] Gemma cleanup failed to load:', err);
      self.postMessage({
        type: 'info',
        text: 'Gemma cleanup failed to load — transcripts will be inserted unpolished.',
      });
      return null;
    }
  })();

  try {
    return await cleanerLoading;
  } finally {
    cleanerLoading = null;
  }
}

async function cleanupText(rawText) {
  const gen = await getCleaner();
  if (!gen) return rawText;
  try {
    const messages = [
      { role: 'system', content: CLEANUP_SYSTEM_PROMPT },
      { role: 'user', content: rawText },
    ];
    const out = await enqueue(() =>
      gen(messages, { max_new_tokens: 512, do_sample: false })
    );
    const reply = out?.[0]?.generated_text;
    const content = Array.isArray(reply) ? reply.at(-1)?.content : reply;
    const cleaned = (content || '').trim();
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
      if (m.config.cleanup === 'on') {
        getCleaner(); // kick off the (large, one-time) load in parallel
      }
    } else if (m.type === 'preload-cleaner') {
      await getCleaner();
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
      } else {
        // Seq2seq generation otherwise defaults to a ~20-token budget,
        // which truncates dictation to a single sentence.
        options.max_new_tokens = 1024;
        if (currentModelId === MODELS.cohere) {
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
      }

      // Measure pure inference time, excluding time spent queued behind the
      // one-time warm-up run.
      let t0 = performance.now();
      let text;
      if (!isWhisper && audioSec > 30) {
        text = await transcribeChunked(p, m.audio, options);
      } else {
        const output = await enqueue(() => {
          t0 = performance.now();
          return p(m.audio, options);
        });
        text = (output.text || '').trim();
      }
      let ms = Math.round(performance.now() - t0);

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

      if (text && m.config.cleanup === 'on' && !cleanerBroken) {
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
