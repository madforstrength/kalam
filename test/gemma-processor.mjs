// Validates the Gemma 4 recipe used by the extension worker:
// - processor call signature is (text, images, AUDIO, options)
// - text-only chat messages use plain-string content (template runs trim on it)
import { AutoProcessor } from '@huggingface/transformers';

const ID = 'onnx-community/gemma-4-E2B-it-ONNX';
const processor = await AutoProcessor.from_pretrained(ID);

const messages = [
  {
    role: 'user',
    content: [
      { type: 'audio' },
      { type: 'text', text: 'Transcribe the following speech segment in English into English text.' },
    ],
  },
];
const prompt = processor.apply_chat_template(messages, {
  enable_thinking: false,
  add_generation_prompt: true,
});

const audio = new Float32Array(32000).map(() => Math.random() * 0.01 - 0.005);
const inputs = await processor(prompt, null, audio, { add_special_tokens: false });
for (const key of ['input_ids', 'input_features']) {
  if (!inputs[key]) throw new Error(`missing ${key} in processor output`);
}
console.log('audio path OK:', Object.keys(inputs).join(', '));

const textPrompt = processor.apply_chat_template(
  [
    { role: 'system', content: 'You clean transcripts.' },
    { role: 'user', content: 'hello world' },
  ],
  { enable_thinking: false, add_generation_prompt: true }
);
const textInputs = await processor(textPrompt, null, null, { add_special_tokens: false });
if (!textInputs.input_ids) throw new Error('text-only path failed');
console.log('text-only path OK');
console.log('ALL RECIPE CHECKS PASSED');
