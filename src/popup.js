// Kalam popup: settings, mic permission state, and model download progress.

const $ = (id) => document.getElementById(id);

const DEFAULTS = { model: 'auto', language: 'auto', cleanup: 'off' };

chrome.storage.local.get(
  { ...DEFAULTS, lastDevice: null, lastModel: null, lastPerf: null },
  (items) => {
    $('model').value = items.model;
    $('language').value = items.language;
    $('cleanup').checked = items.cleanup === 'on';
    if (items.lastDevice) {
      $('status').textContent = `Ready — ${items.lastDevice === 'webgpu' ? 'GPU accelerated' : 'CPU (WASM)'}`;
    }
    if (items.lastPerf) {
      $('status').textContent += ` · last: ${items.lastPerf.audioSec}s audio → ${(items.lastPerf.ms / 1000).toFixed(1)}s (${items.lastPerf.device === 'webgpu' ? 'GPU' : 'CPU'})`;
    }
  }
);

$('model').addEventListener('change', () => {
  chrome.storage.local.set({ model: $('model').value });
});

$('language').addEventListener('change', () => {
  chrome.storage.local.set({ language: $('language').value });
});

$('cleanup').addEventListener('change', () => {
  chrome.storage.local.set({ cleanup: $('cleanup').checked ? 'on' : 'off' });
});

// --- Is the content script alive on the current page? ---

async function checkPageState() {
  const el = $('page-state');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab?.id || !/^https?:/.test(tab.url || '')) {
    el.textContent =
      'Kalam can’t run on this page (Chrome pages, Web Store, new tab). Try a regular website.';
    el.className = 'page-state bad';
    return;
  }
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'kalam:ping' });
    el.textContent = '✓ Active on this page — hold Ctrl+Space or F9 in a text field.';
    el.className = 'page-state ok';
  } catch {
    el.textContent =
      '✗ Not loaded on this page yet — refresh the page (F5), then try again.';
    el.className = 'page-state bad';
  }
}
checkPageState();

// --- Microphone permission state ---
// The authoritative signal is the micGranted flag: set by the permission
// page on success and by any successful recording; cleared on mic-denied.
// Device labels / permissions.query are fallbacks (both can misreport in
// extension popups).

async function refreshMicState() {
  const { micGranted } = await chrome.storage.local.get({ micGranted: false });
  let granted = micGranted;
  if (!granted) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      granted = devices.some((d) => d.kind === 'audioinput' && d.label);
    } catch {}
  }
  if (!granted) {
    try {
      const status = await navigator.permissions.query({ name: 'microphone' });
      granted = status.state === 'granted';
    } catch {}
  }
  $('mic-row').hidden = granted;
}
refreshMicState();

// --- Restore in-flight download / last error when the popup opens ---

chrome.storage.session.get(['download', 'lastError'], (items) => {
  if (items.download && items.download.progress != null) {
    showProgress(items.download.progress, items.download.loaded, items.download.total);
  }
  if (items.lastError) {
    $('status').textContent = `Last dictation failed: ${items.lastError}`;
  }
});

const MB = (bytes) => Math.round(bytes / 1048576);

function showProgress(pct, loaded, total) {
  $('progress-row').hidden = false;
  $('progress-text').textContent = 'Loading speech model…';
  $('progress-pct').textContent =
    total > 0
      ? `${Math.round(pct)}% · ${MB(loaded)}/${MB(total)} MB`
      : `${Math.round(pct)}%`;
  $('progress-fill').style.width = `${pct}%`;
  $('status').textContent = 'Loading model (one time per model)';
}

$('mic-btn').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });
  window.close();
});

// --- Download / prepare the selected model without dictating ---

$('download-btn').addEventListener('click', () => {
  $('download-btn').disabled = true;
  $('status').textContent = 'Preparing model…';
  chrome.runtime.sendMessage({ type: 'kalam:preload' }).catch(() => {});
});

// --- Download progress (broadcast by the offscreen document) ---

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type !== 'kalam:status') return;
  if (msg.status === 'download' && msg.progress != null) {
    showProgress(msg.progress, msg.loaded, msg.total);
  } else if (msg.status === 'info') {
    $('status').textContent = msg.text;
  } else if (msg.status === 'ready') {
    $('progress-row').hidden = true;
    $('download-btn').disabled = false;
    $('status').textContent = `Ready — ${msg.device === 'webgpu' ? 'GPU accelerated' : 'CPU (WASM)'}`;
  }
});
