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

- `parakeet-repro.mjs`: parakeet-ctc-0.6b emits CTC blank at every frame in
  Transformers.js 4.2.0 → empty transcripts on all backends. Reported
  upstream: https://github.com/huggingface/transformers.js/issues/1726
- `gemma-processor.mjs`: guards the Gemma4Processor call signature
  (text, images, AUDIO, options) and the plain-string content requirement
  for text-only chat messages.
