// Kalam ASR worker: runs Whisper locally via Transformers.js.
// WebGPU when available (whisper-large-v3-turbo), WASM fallback (whisper-base).

import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;
// Serve the ONNX Runtime WASM binaries bundled with the extension instead of a CDN.
env.backends.onnx.wasm.wasmPaths = new URL('./ort/', self.location.href).href;
// Single-threaded WASM: extension pages are not cross-origin isolated.
env.backends.onnx.wasm.numThreads = 1;

const MODELS = {
  turbo: {
    id: 'onnx-community/whisper-large-v3-turbo',
    webgpuDtype: { encoder_model: 'fp16', decoder_model_merged: 'q4' },
    wasmDtype: 'q8',
  },
  base: {
    id: 'onnx-community/whisper-base',
    webgpuDtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
    wasmDtype: 'q8',
  },
};

let asr = null;
let loading = null;
let currentModelId = null;

async function detectDevice() {
  try {
    if (self.navigator?.gpu && (await self.navigator.gpu.requestAdapter())) {
      return 'webgpu';
    }
  } catch {}
  return 'wasm';
}

function pickModel(config, device) {
  const key =
    config.model && config.model !== 'auto'
      ? config.model
      : device === 'webgpu'
        ? 'turbo'
        : 'base';
  return { key, spec: MODELS[key] ?? MODELS.base };
}

async function getPipeline(config) {
  const device = await detectDevice();
  const { spec } = pickModel(config, device);

  if (asr && currentModelId === spec.id) return asr;
  if (loading) return loading;

  const seen = new Set();
  loading = pipeline('automatic-speech-recognition', spec.id, {
    device,
    dtype: device === 'webgpu' ? spec.webgpuDtype : spec.wasmDtype,
    progress_callback: (p) => {
      if (p.status === 'progress' && p.total) {
        // Throttle: report each file at ~5% granularity.
        const bucket = `${p.file}:${Math.floor(p.progress / 5)}`;
        if (seen.has(bucket)) return;
        seen.add(bucket);
        self.postMessage({
          type: 'progress',
          file: p.file,
          progress: p.progress,
          loaded: p.loaded,
          total: p.total,
        });
      }
    },
  })
    .then((p) => {
      asr = p;
      currentModelId = spec.id;
      loading = null;
      self.postMessage({ type: 'ready', device, model: spec.id });
      return p;
    })
    .catch((err) => {
      loading = null;
      throw err;
    });

  return loading;
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'preload') {
      await getPipeline(m.config);
    } else if (m.type === 'transcribe') {
      const p = await getPipeline(m.config);
      const options = { task: 'transcribe' };
      if (m.config.language && m.config.language !== 'auto') {
        options.language = m.config.language;
      }
      const output = await p(m.audio, options);
      self.postMessage({ type: 'result', text: (output.text || '').trim() });
    }
  } catch (err) {
    self.postMessage({ type: 'error', error: String(err?.message || err) });
  }
};
