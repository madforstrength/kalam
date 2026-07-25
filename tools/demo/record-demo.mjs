// Records the Kalam demo automatically: real Chrome + the real extension,
// with a TTS WAV standing in for the microphone
// (--use-file-for-fake-audio-capture). Each shot is one launch (the fake
// mic restarts its file per capture) and produces one .webm clip.
//
// Usage:
//   node tools/demo/record-demo.mjs warmup   # one-time: downloads the model into the demo profile
//   node tools/demo/record-demo.mjs hero     # clip 1: hold-to-talk transcription
//   node tools/demo/record-demo.mjs offline  # clip 2: same, with the page offline
import puppeteer from 'puppeteer';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const dist = path.join(root, 'dist');
const profile = path.join(here, '.profile');

const SHOTS = {
  warmup: { wav: 'voice-hero.wav', record: false, offline: false, holdMs: 11000 },
  hero: { wav: 'voice-hero.wav', record: true, offline: false, holdMs: 11000 },
  offline: { wav: 'voice-offline.wav', record: true, offline: true, holdMs: 10000 },
  // Hands the rig to a human for up to 10 minutes (fake mic still active —
  // dictations transcribe the WAV narration, not the real microphone).
  interactive: { wav: 'voice-hero.wav', record: false, offline: false, holdMs: 0, manual: true },
};

const shotName = process.argv[2] || 'hero';
const shot = SHOTS[shotName];
if (!shot) {
  console.error(`unknown shot "${shotName}" — use: ${Object.keys(SHOTS).join(', ')}`);
  process.exit(1);
}

const wavPath = path.join(here, shot.wav);
if (!fs.existsSync(wavPath)) {
  console.error(`missing ${shot.wav} — run tools/demo/gen-voice.ps1 first`);
  process.exit(1);
}
if (!fs.existsSync(path.join(dist, 'manifest.json'))) {
  console.error('missing dist/ — run npm run build first');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Content scripts don't run on file:// without a per-extension toggle —
// serve the demo page over localhost instead.
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(fs.readFileSync(path.join(here, 'demo-page.html')));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const pageUrl = `http://127.0.0.1:${server.address().port}/`;

// Browser pick, in order of what actually works on this machine:
// - Chrome stable ignores --load-extension (Chrome 137+ policy).
// - Chrome for Testing hangs worker module evaluation here.
// - KALAM_RIG_EXE overrides (e.g. Edge, Canary).
const rigExe = process.env.KALAM_RIG_EXE || null;

const browser = await puppeteer.launch({
  headless: false,
  ...(rigExe ? { executablePath: rigExe } : {}),
  userDataDir: profile,
  args: [
    `--disable-extensions-except=${dist}`,
    `--load-extension=${dist}`,
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${wavPath}%noloop`,
    '--window-size=1280,860',
    '--hide-crash-restore-bubble',
  ],
  defaultViewport: { width: 1280, height: 800 },
});

// Pipe console output from any extension context (service worker,
// offscreen document) and the demo page to stdout, prefixed.
async function tapTarget(target, label) {
  // NEVER attach to worker targets ('other'): a CDP session pauses a worker
  // at its first instruction until a debugger resume — freezing inference.
  if (target.type() === 'other') return;
  try {
    const session = await target.createCDPSession();
    await session.send('Runtime.enable');
    await session.send('Runtime.runIfWaitingForDebugger').catch(() => {});
    session.on('Runtime.consoleAPICalled', (ev) => {
      const text = ev.args.map((a) => a.value ?? a.description ?? '').join(' ');
      console.log(`[${label}] ${text}`);
    });
    session.on('Runtime.exceptionThrown', (ev) => {
      console.log(`[${label}] EXCEPTION: ${ev.exceptionDetails.text} ${ev.exceptionDetails.exception?.description || ''}`);
    });
  } catch (e) {
    console.log(`[tap ${label}] failed: ${e.message}`);
  }
}

browser.on('targetcreated', (t) => {
  const url = t.url();
  if (url.startsWith('chrome-extension://')) {
    tapTarget(t, t.type() === 'service_worker' ? 'sw' : url.split('/').pop());
  }
});
for (const t of browser.targets()) {
  if (t.url().startsWith('chrome-extension://')) {
    tapTarget(t, t.type() === 'service_worker' ? 'sw' : t.url().split('/').pop());
  }
}

const presetModel = process.argv[3] || 'base';

try {
  // Preset the engine deterministically via the popup page — otherwise Auto
  // picks a large model on WebGPU machines and every take stalls on a
  // multi-hundred-MB download.
  const sw = await browser.waitForTarget(
    (t) => t.type() === 'service_worker' && t.url().includes('background.js'),
    { timeout: 20000 }
  );
  const extId = new URL(sw.url()).host;
  const pop = await browser.newPage();
  await pop.goto(`chrome-extension://${extId}/popup.html`);
  await pop.select('#model', presetModel);
  await pop.select('#language', 'en');
  await sleep(400);
  await pop.close();
  console.log(`model preset: ${presetModel}`);

  const page = await browser.newPage();
  page.on('console', (m) => console.log(`[page] ${m.text()}`));
  await page.goto(pageUrl);
  await sleep(1000);

  if (shot.offline) {
    const cdp = await page.createCDPSession();
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await sleep(500);
  }

  if (shot.manual) {
    console.log('INTERACTIVE MODE: the browser is yours for up to 10 minutes.');
    console.log('- Click the text box, hold Ctrl+Space ~10s, release (the fake mic speaks the demo narration).');
    console.log('- Use the Kalam popup / Models tab to download or switch models (e.g. Cohere).');
    console.log('- Close the demo TAB when finished (or wait out the timer).');
    const end = Date.now() + 600000;
    while (Date.now() < end && !page.isClosed()) await sleep(1000);
  }

  let recorder = null;
  const outFile = path.join(here, `clip-${shotName}.webm`);
  if (shot.record) {
    recorder = await page.screencast({ path: outFile });
    await sleep(800);
  }

  let text = '';
  if (!shot.manual) {
    // Click into the pad and dictate: hold Ctrl+Space for the narration length.
    await page.click('#pad');
    await sleep(600);
    await page.keyboard.down('ControlLeft');
    await page.keyboard.down('Space');
    console.log(`recording ${shotName}: holding for ${shot.holdMs}ms while the "mic" speaks…`);
    await sleep(1200);
    // Did the content script react? Its overlay host is visible from the page DOM.
    const overlay = await page.evaluate(() => {
      const host = document.querySelector('kalam-overlay');
      return host ? `present (display=${host.style.display || 'default'})` : 'MISSING';
    });
    console.log(`overlay after keydown: ${overlay}`);
    await sleep(shot.holdMs - 1200);
    await page.keyboard.up('Space');
    await page.keyboard.up('ControlLeft');

    // Wait for the transcript to land in the textarea. Warm-up runs may sit
    // behind a large one-time model download; recorded takes must be quick.
    const deadline = Date.now() + (shot.record ? 120000 : 900000);
    while (Date.now() < deadline) {
      text = await page.$eval('#pad', (el) => el.value);
      if (text.trim().length > 20) break;
      await sleep(500);
    }
    console.log(`transcript: ${JSON.stringify(text.trim())}`);
  }

  // Diagnostics: what does the extension itself think happened?
  try {
  console.log(
    'targets:',
    browser
      .targets()
      .map((t) => `${t.type()}:${t.url()}`)
      .join(' | ')
  );
  const extTarget = browser.targets().find((t) => t.url().startsWith('chrome-extension://'));
  if (extTarget) {
    const extId = new URL(extTarget.url()).host;
    const popup = await browser.newPage();
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await sleep(500);
    const state = await popup.evaluate(async () => ({
      session: await chrome.storage.session.get(null),
      local: await chrome.storage.local.get(null),
    }));
    console.log('ext state:', JSON.stringify(state).slice(0, 2500));
    await popup.close();
  } else {
    console.log('no chrome-extension target visible (offscreen never created?)');
  }
  } catch (err) {
    console.log(`state dump failed: ${err.message}`);
  }

  await sleep(2500); // linger on the result
  if (recorder) {
    await recorder.stop();
    console.log(`saved ${outFile}`);
  }
  if (!shot.manual && !text.trim()) {
    console.error('NO TRANSCRIPT — check the extension state in the demo profile');
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  server.close();
}
