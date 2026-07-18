# Kalam — Private On-Device Dictation for Chrome

**Hold Ctrl+Space. Speak. Release. Your words appear where you were typing.**

Kalam (Arabic: كلام, "speech") is an open-source push-to-talk dictation
extension that runs state-of-the-art speech recognition **entirely on your
computer**. No cloud, no account, no API key, no subscription — and no audio
or transcript ever leaves your device. Turn on airplane mode and it still
works (after the one-time model download).

## How it works

- Focus any text field on any website, **hold Ctrl+Space**, and speak.
- Release the key — the transcript is inserted at your cursor.
- If no text field is focused, the transcript is copied to your clipboard.

Speech recognition runs locally via [Transformers.js](https://github.com/huggingface/transformers.js)
and ONNX Runtime Web:

| Your hardware | Model used | Accuracy |
|---|---|---|
| WebGPU-capable (most machines since ~2019) | Whisper Large v3 Turbo (~600 MB, one-time download) | Near state of the art |
| CPU-only fallback (WASM) | Whisper Base (~80 MB) | Good for short dictation |

Both are selectable in the popup, along with the transcription language
(Whisper is multilingual — English, Arabic, Urdu, Hindi, Spanish, French,
German, Chinese, Japanese, and ~90 more via auto-detect).

## Privacy, verifiably

- All inference happens in an extension-local worker; the ONNX runtime and
  WASM binaries ship inside the extension — no CDN.
- The only network traffic ever is the one-time model download from
  huggingface.co. Watch the network panel, or go offline: dictation keeps working.
- The microphone is captured only while the key is held, and released the
  moment you let go (Chrome's mic indicator confirms this).
- No analytics, no telemetry, MIT licensed.

## Install (development)

```bash
npm install
npm run build
```

Then in Chrome: `chrome://extensions` → enable **Developer mode** →
**Load unpacked** → select the `dist/` folder.

First use: click the Kalam toolbar icon and grant microphone access (one
time), then hold Ctrl+Space in any text field.

## Architecture

```
content script (per page)          offscreen document (extension origin)
┌─────────────────────────┐        ┌──────────────────────────────────┐
│ hotkey hold/release     │  msgs  │ getUserMedia → MediaRecorder      │
│ status overlay          │◄──────►│ decode → 16 kHz mono Float32      │
│ insert text at caret    │  (SW   │ ┌──────────────────────────────┐ │
└─────────────────────────┘ router)│ │ ASR worker: Transformers.js  │ │
                                   │ │ Whisper on WebGPU / WASM     │ │
                                   │ └──────────────────────────────┘ │
                                   └──────────────────────────────────┘
```

Audio never crosses the extension messaging boundary — capture and inference
both live in the offscreen document; only the finished text is routed back to
the page.

## Engines

| Engine | Size | Languages | Notes |
|---|---|---|---|
| Parakeet CTC 0.6B | 0.6–1.2 GB | English | **Temporarily disabled**: model emits only CTC blanks in Transformers.js 4.2 on all backends — reported upstream in [transformers.js#1726](https://github.com/huggingface/transformers.js/issues/1726). Will return via a fixed release or the parakeet.js runtime |
| Whisper Large v3 Turbo | ~600 MB | ~100 | Best language coverage |
| Whisper Base | ~80 MB | ~100 | Light; CPU-friendly fallback |
| Cohere Transcribe | ~1.2 GB | 14 (EU/APAC/MENA) | Top leaderboard accuracy; GPU only |
| Gemma 4 E2B (cleanup) | ~1.6 GB | — | Opt-in transcript polish: punctuation, casing, spoken corrections; GPU only |

"Auto" measures your hardware and picks accordingly, downgrading
automatically if a model proves too slow on your machine.

## Roadmap

- [ ] Configurable hotkey
- [ ] Parakeet TDT v3 (multilingual, 25 European languages — needs a TDT decoder, not yet in Transformers.js)
- [ ] Custom vocabulary (names, jargon) via decoder prompting
- [ ] Streaming partial transcripts while the key is held
- [ ] Toggle mode via `chrome.commands` for pages where content scripts can't run

## License

MIT
