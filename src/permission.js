// Requests mic permission for the extension origin. Once granted here, the
// offscreen document can capture audio without any further prompts.

const result = document.getElementById('result');

document.getElementById('grant').addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    result.textContent = '✓ Microphone enabled. You can close this tab and start dictating.';
    result.className = 'ok';
  } catch (err) {
    result.textContent =
      '✗ Permission was denied. Click the mic icon in the address bar (or Chrome settings) to allow it, then try again.';
    result.className = 'fail';
  }
});
