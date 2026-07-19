// WAV (PCM s16le) -> 16 kHz mono Float32Array for test scripts.
// Parses the fmt chunk, downmixes to mono, and linearly resamples — a bare
// Float32Array carries no rate/channel metadata, so this MUST match what the
// pipeline expects (16 kHz mono). Getting this wrong feeds models noise and
// produces convincing-looking "bugs" (see transformers.js#1726).
export function wavToFloat32(buf, targetRate = 16000) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('not a WAV');
  let off = 12;
  let channels = 1;
  let sampleRate = 16000;
  let data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      const audioFormat = buf.readUInt16LE(off + 8);
      if (audioFormat !== 1) throw new Error(`unsupported WAV format ${audioFormat}`);
      channels = buf.readUInt16LE(off + 10);
      sampleRate = buf.readUInt32LE(off + 12);
      const bits = buf.readUInt16LE(off + 22);
      if (bits !== 16) throw new Error(`unsupported bit depth ${bits}`);
    } else if (id === 'data') {
      data = { start: off + 8, size };
    }
    off += 8 + size + (size % 2);
  }
  if (!data) throw new Error('no data chunk');

  // Decode + downmix to mono.
  const frames = Math.floor(data.size / 2 / channels);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      sum += buf.readInt16LE(data.start + (i * channels + c) * 2);
    }
    mono[i] = sum / channels / 32768;
  }
  if (sampleRate === targetRate) return mono;

  // Linear resample.
  const outLen = Math.floor((frames * targetRate) / sampleRate);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = (i * sampleRate) / targetRate;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    out[i] = mono[i0] * (1 - frac) + (mono[Math.min(i0 + 1, frames - 1)] || 0) * frac;
  }
  return out;
}

export async function fetchSample() {
  const res = await fetch(
    'https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav'
  );
  if (!res.ok) throw new Error(`sample fetch failed: ${res.status}`);
  return wavToFloat32(Buffer.from(await res.arrayBuffer()));
}
