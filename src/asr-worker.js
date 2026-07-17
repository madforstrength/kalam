// Kalam ASR worker: runs Whisper locally via Transformers.js.
// Tries the best (model, device) combination the hardware supports and falls
// back automatically so a dictation always produces a transcript or a
// visible error — never a silent hang.

import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;
// Serve the ONNX Runtime WASM binaries bundled with the extension instead of a CDN.
env.backends.onnx.wasm.wasmPaths = new URL('./ort/', self.location.href).href;
// Multi-threaded WASM when the extension pages are cross-origin isolated
// (COOP/COEP set in the manifest); single-threaded otherwise.
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated
  ? Math.min(4, self.navigator?.hardwareConcurrency || 1)
  : 1;

const TURBO = 'onnx-community/whisper-large-v3-turbo';
const BASE = 'onnx-community/whisper-base';

let asr = null;
let loading = null;
let currentKey = null; // config key ('auto' | 'turbo' | 'base') the pipeline was built for
let currentModelId = null; // actual model id that loaded
let currentDevice = null;

// Serialize inferences (warm-up and real requests share one ORT session).
let inferenceQueue = Promise.resolve();
function enqueue(fn) {
  const run = inferenceQueue.then(fn, fn);
  inferenceQueue = run.catch(() => {});
  return run;
}
const warmed = new Set();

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
  const turboGpu = {
    id: TURBO,
    device: 'webgpu',
    dtype: { encoder_model: hw.f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' },
  };
  const baseGpu = { id: BASE, device: 'webgpu', dtype: 'fp32' };
  const baseWasm = { id: BASE, device: 'wasm', dtype: 'q8' };
  const turboWasm = { id: TURBO, device: 'wasm', dtype: 'q8' };

  if (config.model === 'turbo') {
    return hw.device === 'webgpu' ? [turboGpu, turboWasm, baseWasm] : [turboWasm, baseWasm];
  }
  if (config.model === 'base') {
    return hw.device === 'webgpu' ? [baseGpu, baseWasm] : [baseWasm];
  }
  // auto: turbo only on GPUs with f16 (without it the fp32 encoder is huge
  // and slow); otherwise base, GPU first.
  if (hw.device === 'webgpu') {
    return hw.f16 ? [turboGpu, baseGpu, baseWasm] : [baseGpu, baseWasm];
  }
  return [baseWasm];
}

// Aggregate per-file progress into one overall percentage.
function makeProgressReporter() {
  const files = new Map();
  let lastSent = -1;
  return (p) => {
    if (!p.file) return;
    if (p.status === 'initiate') {
      files.set(p.file, { loaded: 0, total: 0 });
    } else if (p.status === 'progress') {
      files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
    } else if (p.status === 'done') {
      const f = files.get(p.file);
      if (f && f.total) f.loaded = f.total;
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
      self.postMessage({ type: 'progress', progress: pct, loaded, total });
    }
  };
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
          progress_callback: makeProgressReporter(),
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

function keyFor(config) {
  return config.model || 'auto';
}

function shortName(id) {
  return id.includes('turbo') ? 'Whisper Turbo' : 'Whisper Base';
}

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
    } else if (m.type === 'transcribe') {
      const p = await getPipeline(m.config);
      const options = { task: 'transcribe' };
      if (m.config.language && m.config.language !== 'auto') {
        options.language = m.config.language;
      }
      const audioSec = m.audio.length / 16000;
      // Measure pure inference time, excluding time spent queued behind the
      // one-time warm-up run.
      let t0 = 0;
      const output = await enqueue(() => {
        t0 = performance.now();
        return p(m.audio, options);
      });
      self.postMessage({
        type: 'result',
        text: (output.text || '').trim(),
        ms: Math.round(performance.now() - t0),
        audioSec: Math.round(audioSec * 10) / 10,
        device: currentDevice,
        model: currentModelId,
      });
    }
  } catch (err) {
    self.postMessage({ type: 'error', error: String(err?.message || err) });
  }
};
