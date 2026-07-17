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

function toOffscreen(type) {
  chrome.runtime.sendMessage({ type }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  (async () => {
    switch (msg.type) {
      // --- from content script ---
      case 'kalam:start':
        await rememberCaller(sender);
        await ensureOffscreen();
        toOffscreen('kalam:offscreen-start');
        break;
      case 'kalam:stop':
        toOffscreen('kalam:offscreen-stop');
        break;
      case 'kalam:cancel':
        toOffscreen('kalam:offscreen-cancel');
        break;

      // --- from offscreen document ---
      case 'kalam:transcript':
      case 'kalam:status':
        // Popup (if open) receives these directly via the runtime broadcast;
        // content scripts only via tabs.sendMessage.
        await forwardToCaller(msg);
        break;
      case 'kalam:mic-denied':
        await forwardToCaller({ type: 'kalam:transcript', error: 'mic-denied' });
        chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });
        break;
    }
  })();
  return false;
});
