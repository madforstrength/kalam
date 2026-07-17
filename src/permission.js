// Requests mic permission for the extension origin. Once granted here, the
// offscreen document can capture audio without any further prompts.

const result = document.getElementById('result');

document.getElementById('grant').addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    chrome.storage.local.set({ micGranted: true });

    // "Allow this time" grants access now but doesn't persist — Kalam would
    // ask again every session. Detect that and steer the user to the
    // permanent option.
    let persistent = true;
    try {
      const status = await navigator.permissions.query({ name: 'microphone' });
      persistent = status.state === 'granted';
    } catch {}

    if (persistent) {
      result.textContent =
        '✓ Microphone enabled. You can close this tab and start dictating.';
      result.className = 'ok';
    } else {
      result.textContent =
        '⚠ You chose "Allow this time", which Chrome forgets after this session. ' +
        'Click the button again and choose "Allow while visiting this site" so Kalam works permanently.';
      result.className = 'fail';
    }
  } catch (err) {
    result.textContent =
      '✗ Permission was denied. Click the mic icon in the address bar (or Chrome settings) to allow it, then try again.';
    result.className = 'fail';
  }
});
