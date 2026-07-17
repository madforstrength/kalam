// Kalam popup: settings, mic permission state, and model download progress.

const $ = (id) => document.getElementById(id);

const DEFAULTS = { model: 'auto', language: 'auto' };

chrome.storage.local.get({ ...DEFAULTS, lastDevice: null, lastModel: null }, (items) => {
  $('model').value = items.model;
  $('language').value = items.language;
  if (items.lastDevice) {
    $('status').textContent = `Ready — ${items.lastDevice === 'webgpu' ? 'GPU accelerated' : 'CPU (WASM)'}`;
  }
});

$('model').addEventListener('change', () => {
  chrome.storage.local.set({ model: $('model').value });
});

$('language').addEventListener('change', () => {
  chrome.storage.local.set({ language: $('language').value });
});

// --- Microphone permission state ---

async function refreshMicState() {
  try {
    const status = await navigator.permissions.query({ name: 'microphone' });
    $('mic-row').hidden = status.state === 'granted';
    status.onchange = () => {
      $('mic-row').hidden = status.state === 'granted';
    };
  } catch {
    // permissions.query unsupported — leave the row hidden.
  }
}
refreshMicState();

$('mic-btn').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });
  window.close();
});

// --- Download progress (broadcast by the offscreen document) ---

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type !== 'kalam:status') return;
  if (msg.status === 'download') {
    $('progress-row').hidden = false;
    $('progress-text').textContent = `Downloading ${msg.file || 'model'}…`;
    if (msg.progress != null) {
      $('progress-pct').textContent = `${Math.round(msg.progress)}%`;
      $('progress-fill').style.width = `${msg.progress}%`;
    }
    $('status').textContent = 'Downloading model (one time only)';
  } else if (msg.status === 'ready') {
    $('progress-row').hidden = true;
    $('status').textContent = `Ready — ${msg.device === 'webgpu' ? 'GPU accelerated' : 'CPU (WASM)'}`;
  }
});
