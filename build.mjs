import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const dist = 'dist';
const watch = process.argv.includes('--watch');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const options = {
  entryPoints: [
    'src/background.js',
    'src/content.js',
    'src/offscreen.js',
    'src/asr-worker.js',
    'src/popup.js',
    'src/permission.js',
  ],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  outdir: dist,
  minify: false,
  sourcemap: false,
  logLevel: 'info',
};

function copyStatic() {
  for (const f of [
    'manifest.json',
    'offscreen.html',
    'popup.html',
    'popup.css',
    'permission.html',
  ]) {
    cpSync(`src/${f}`, `${dist}/${f}`);
  }

  // ONNX Runtime WASM binaries, served locally (no CDN — privacy guarantee).
  mkdirSync(`${dist}/ort`, { recursive: true });
  for (const f of [
    'ort-wasm-simd-threaded.wasm',
    'ort-wasm-simd-threaded.mjs',
    'ort-wasm-simd-threaded.jsep.wasm',
    'ort-wasm-simd-threaded.jsep.mjs',
  ]) {
    cpSync(`node_modules/onnxruntime-web/dist/${f}`, `${dist}/ort/${f}`);
  }
}

if (watch) {
  const ctx = await esbuild.context(options);
  copyStatic();
  await ctx.watch();
  console.log('watching…');
} else {
  await esbuild.build(options);
  copyStatic();
  console.log('build complete → dist/');
}
