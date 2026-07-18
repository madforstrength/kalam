// Repro for https://github.com/huggingface/transformers.js/issues/1726
// parakeet-ctc-0.6b decodes to empty text: the model emits the CTC blank
// token at every frame.
import { pipeline, AutoProcessor, AutoModel } from '@huggingface/transformers';
import { fetchSample } from './wav.mjs';

const ID = 'onnx-community/parakeet-ctc-0.6b-ONNX';
const audio = (await fetchSample()).slice(0, 16000 * 7);

const asr = await pipeline('automatic-speech-recognition', ID, { dtype: 'q8' });
const out = await asr(audio.slice());
console.log('pipeline result:', JSON.stringify(out)); // expected bug: {"text":""}

const processor = await AutoProcessor.from_pretrained(ID);
const model = await AutoModel.from_pretrained(ID, { dtype: 'q8' });
const { logits } = await model(await processor(audio));
const [, frames, vocab] = logits.dims;
const ids = [];
for (let t = 0; t < frames; t++) {
  let best = 0;
  let bestV = -Infinity;
  for (let v = 0; v < vocab; v++) {
    const val = logits.data[t * vocab + v];
    if (val > bestV) {
      bestV = val;
      best = v;
    }
  }
  ids.push(best);
}
const blanks = ids.filter((i) => i === vocab - 1).length;
console.log(`frames: ${frames}, blank (id ${vocab - 1}) frames: ${blanks}`);
console.log(blanks === frames ? 'BUG REPRODUCED: all frames are blank' : 'model produced non-blank frames — bug may be fixed!');
