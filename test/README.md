# Manual Node checks

These scripts exercise the exact model recipes the extension uses, in Node —
useful for separating "our code is wrong" from "the library/model is broken"
without a browser in the loop. They download models into Node's cache on
first run (sizes noted per script) and are run manually:

```bash
node test/gemma-processor.mjs     # few MB — validates the Gemma STT/cleanup recipe
node test/parakeet-repro.mjs      # ~600 MB — repro for transformers.js#1726
```

Findings so far:

- `parakeet-repro.mjs`: originally "reproduced" empty transcripts and was
  filed as transformers.js#1726 — which turned out to be OUR bug: the test
  WAV is 44.1 kHz stereo and the old helper decoded it as 16 kHz mono,
  feeding the model noise (all-blank CTC output is the correct response to
  noise). With `wav.mjs` doing proper downmix+resample, Parakeet transcribes
  correctly. Issue closed with a correction. Lesson: validate the test
  harness's own inputs before blaming the model.
- `gemma-processor.mjs`: guards the Gemma4Processor call signature
  (text, images, AUDIO, options) and the plain-string content requirement
  for text-only chat messages.
