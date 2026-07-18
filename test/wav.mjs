// Minimal WAV (PCM s16le) -> Float32Array decoder for test scripts.
export function wavToFloat32(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('not a WAV');
  let off = 12;
  while (off < buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'data') {
      const n = size / 2;
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(off + 8 + i * 2) / 32768;
      return out;
    }
    off += 8 + size + (size % 2);
  }
  throw new Error('no data chunk');
}

export async function fetchSample() {
  const res = await fetch(
    'https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav'
  );
  if (!res.ok) throw new Error(`sample fetch failed: ${res.status}`);
  return wavToFloat32(Buffer.from(await res.arrayBuffer()));
}
