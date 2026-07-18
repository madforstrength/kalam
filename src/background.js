// Kalam service worker: routes messages between content scripts, the
// offscreen document (mic capture + inference), and the popup.
//
// The requesting tab/frame is kept in chrome.storage.session because the
// service worker can be killed and restarted between start and transcript.

const OFFSCREEN_URL = 'offscreen.html';

let creating = null;

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
  });
  if (contexts.length > 0) return;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_URL,
        reasons: ['USER_MEDIA'],
        justification:
          'Records microphone audio while the dictation key is held and transcribes it locally on this device.',
      })
      .finally(() => {
        creating = null;
      });
  }
  await creating;
}

async function rememberCaller(sender) {
  await chrome.storage.session.set({
    callerTabId: sender.tab?.id ?? null,
    callerFrameId: sender.frameId ?? null,
  });
}

async function forwardToCaller(msg) {
  const { callerTabId, callerFrameId } = await chrome.storage.session.get([
    'callerTabId',
    'callerFrameId',
  ]);
  if (callerTabId == null) return;
  const opts = callerFrameId != null ? { frameId: callerFrameId } : {};
  try {
    await chrome.tabs.sendMessage(callerTabId, msg, opts);
  } catch {
    // Tab or frame is gone; nothing to do.
  }
}

async function toOffscreen(msg, attempt = 0) {
  try {
    await chrome.runtime.sendMessage(msg);
  } catch {
    // The offscreen document may still be booting; retry briefly.
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 150));
      return toOffscreen(msg, attempt + 1);
    }
  }
}

// Offscreen documents can't use chrome.storage, so settings are read here
// and passed along with the start message.
const SETTINGS_DEFAULTS = {
  model: 'auto',
  language: 'auto',
  cleanup: 'off',
  voiceCommands: 'on',
};

// Auto mode learns from measured performance: once turbo measures far slower
// than real time on this machine, Auto sticks with base (a sticky flag, not
// a last-run check — otherwise the choice oscillates and the worker reloads
// a different model on every dictation).
function isTooSlow(perf) {
  return perf.ms > Math.max(4000, 2500 * (perf.audioSec || 0));
}

async function getEffectiveConfig() {
  const items = await chrome.storage.local.get({
    ...SETTINGS_DEFAULTS,
    autoPrefersBase: false,
  });
  const config = {
    model: items.model,
    language: items.language,
    cleanup: items.cleanup,
    voiceCommands: items.voiceCommands,
  };
  // Parakeet is disabled (decoding broken in Transformers.js 4.2); rescue
  // any stale selection.
  if (config.model === 'parakeet') config.model = 'auto';
  if (config.model === 'auto' && items.autoPrefersBase) {
    config.model = 'base';
  }
  return config;
}

// Content scripts are only auto-injected into pages loaded after install.
// Inject into all existing tabs so dictation works immediately.
chrome.runtime.onInstalled.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  for (const tab of tabs) {
    chrome.scripting
      .executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ['content.js'],
      })
      .catch(() => {}); // chrome:// pages, store pages, etc.
  }
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  (async () => {
    switch (msg.type) {
      // --- from content script ---
      case 'kalam:start': {
        await rememberCaller(sender);
        await ensureOffscreen();
        toOffscreen({ type: 'kalam:offscreen-start', config: await getEffectiveConfig() });
        break;
      }
      case 'kalam:stop':
        toOffscreen({ type: 'kalam:offscreen-stop' });
        break;
      case 'kalam:cancel':
        toOffscreen({ type: 'kalam:offscreen-cancel' });
        break;
      // From the popup: download/prepare a model now (msg.model overrides the
      // configured one; 'gemma' targets the cleanup model).
      case 'kalam:preload': {
        await ensureOffscreen();
        if (msg.model === 'gemma') {
          toOffscreen({ type: 'kalam:offscreen-preload-cleaner' });
          break;
        }
        const config = await getEffectiveConfig();
        if (msg.model) config.model = msg.model;
        toOffscreen({ type: 'kalam:offscreen-preload', config });
        break;
      }

      // --- from offscreen document ---
      case 'kalam:status':
        if (msg.status === 'ready' || msg.status === 'cleaner-ready') {
          if (msg.status === 'ready') {
            chrome.storage.local.set({ lastDevice: msg.device, lastModel: msg.model });
          }
          chrome.storage.session.remove(['download', 'lastError']);
        } else if (msg.status === 'download') {
          // Persist so the popup can show progress even if opened mid-download.
          chrome.storage.session.set({
            download: {
              progress: msg.progress,
              loaded: msg.loaded,
              total: msg.total,
              model: msg.model,
            },
          });
        }
        await forwardToCaller(msg);
        break;
      case 'kalam:transcript':
        // Popup (if open) receives these directly via the runtime broadcast;
        // content scripts only via tabs.sendMessage.
        if (msg.error) {
          chrome.storage.session.set({ lastError: msg.error });
        } else if (msg.ms != null) {
          const perf = {
            ms: msg.ms,
            audioSec: msg.audioSec,
            device: msg.device,
            model: msg.model,
          };
          chrome.storage.local.set({
            lastPerf: perf,
            // A successful recording proves mic permission is granted.
            micGranted: true,
          });
          if (/turbo/.test(perf.model || '')) {
            const { autoPrefersBase } = await chrome.storage.local.get({
              autoPrefersBase: false,
            });
            if (isTooSlow(perf) && !autoPrefersBase) {
              chrome.storage.local.set({ autoPrefersBase: true });
              chrome.runtime
                .sendMessage({
                  type: 'kalam:status',
                  status: 'info',
                  text: 'Turbo is slow on this device — Auto will use Whisper Base from now on.',
                })
                .catch(() => {});
            } else if (!isTooSlow(perf) && autoPrefersBase) {
              // Turbo ran fine (e.g. new GPU/driver) — let Auto use it again.
              chrome.storage.local.set({ autoPrefersBase: false });
            }
          }
          chrome.storage.session.remove('lastError');
        }
        await forwardToCaller(msg);
        break;
      case 'kalam:mic-denied':
        chrome.storage.local.set({ micGranted: false });
        await forwardToCaller({ type: 'kalam:transcript', error: 'mic-denied' });
        chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });
        break;
    }
  })();
  return false;
});
