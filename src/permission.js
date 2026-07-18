// Requests mic permission for the extension origin. Once granted here, the
// offscreen document can capture audio without any further prompts.

const result = document.getElementById('result');

// --- Live mic level meter ---

let testStream = null;
let audioCtx = null;

document.getElementById('test').addEventListener('click', async () => {
  const btn = document.getElementById('test');
  if (testStream) {
    testStream.getTracks().forEach((t) => t.stop());
    testStream = null;
    if (audioCtx) audioCtx.close();
    btn.textContent = 'Test microphone';
    document.getElementById('meter-wrap').hidden = true;
    return;
  }
  try {
    testStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    result.textContent = '✗ Microphone permission needed first — click "Allow microphone" above.';
    result.className = 'fail';
    return;
  }
  btn.textContent = 'Stop test';
  document.getElementById('meter-wrap').hidden = false;
  document.getElementById('mic-name').textContent =
    `Device: ${testStream.getAudioTracks()[0]?.label || 'unknown'}`;

  audioCtx = new AudioContext();
  const source = audioCtx.createMediaStreamSource(testStream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);
  const data = new Float32Array(analyser.fftSize);
  let sawSound = false;

  (function tick() {
    if (!testStream) return;
    analyser.getFloatTimeDomainData(data);
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > peak) peak = a;
    }
    document.getElementById('meter').style.width = `${Math.min(100, peak * 160)}%`;
    if (peak > 0.02) sawSound = true;
    const st = document.getElementById('meter-status');
    st.textContent = sawSound ? '✓ Hearing you' : 'Silence so far…';
    st.style.color = sawSound ? '#30a14e' : '#d70015';
    requestAnimationFrame(tick);
  })();
});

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
