import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync, readdirSync } from 'node:fs';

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

  cpSync('src/icons', `${dist}/icons`, { recursive: true });

  // ONNX Runtime WASM binaries, served locally (no CDN — privacy guarantee).
  // Copy every runtime variant: the backend picks one at runtime (plain for
  // WASM, asyncify/jspi/jsep for WebGPU depending on ORT version and flags).
  mkdirSync(`${dist}/ort`, { recursive: true });
  const ortDist = 'node_modules/onnxruntime-web/dist';
  for (const f of readdirSync(ortDist)) {
    if (f.startsWith('ort-wasm-simd-threaded') && /\.(wasm|mjs)$/.test(f)) {
      cpSync(`${ortDist}/${f}`, `${dist}/ort/${f}`);
    }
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
