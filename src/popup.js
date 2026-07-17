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
