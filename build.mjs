import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const dist = 'dist';
const watch = process.argv.includes('--watch');
const pack = process.argv.includes('--package');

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

// Zip dist/ for the Chrome Web Store.
//
// Deliberately NOT PowerShell's Compress-Archive: it stores entry paths with
// backslashes ("icons\icon16.png"), which violates the ZIP spec (APPNOTE
// 4.4.17.1 — forward slashes only). Windows Explorer tolerates it, so an
// unpacked install looks fine, but strict unzippers — including the Web
// Store's — can read those as flat filenames and fail to resolve the paths
// the manifest references. bsdtar (shipped in System32 since Windows 10)
// writes correct entries; on other platforms plain `tar` does too.
function packageZip() {
  const out = 'kalam-extension.zip';
  rmSync(out, { force: true });
  const tar =
    process.platform === 'win32'
      ? `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\tar.exe`
      : 'tar';
  // Enumerate top-level entries so the archive has no "./" prefix and the
  // manifest sits at the archive root, as the Web Store requires.
  // -f is resolved against the original cwd, before -C takes effect, so the
  // output path must be absolute.
  const entries = readdirSync(dist);
  execFileSync(tar, ['-a', '-c', '-f', resolve(out), '-C', dist, ...entries], {
    stdio: 'inherit',
  });
  console.log(`packaged → ${out}`);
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
  if (pack) packageZip();
}
