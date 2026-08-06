# Chrome Web Store listing — Kalam

Copy-paste source for the Developer Dashboard. Keep this in sync with
`src/manifest.json` and `docs/privacy.html` when either changes.

Package: `kalam-extension.zip` (built by `npm run package`)
Version: 0.3.0

---

## Store listing tab

**Extension name** (auto-filled from manifest, 75 char max — currently 35)

```
Kalam — Private On-Device Dictation
```

**Short description** (auto-filled from manifest, 132 char max — currently 126)

```
Hold Ctrl+Space, speak, release. Your words appear where you were typing. 100% on-device — no audio ever leaves your computer.
```

**Category:** Workflow & Planning
*(Accessibility is a defensible alternative — dictation is an access tool for
many users. Workflow & Planning has far more browsing traffic; Accessibility
has less competition. Pick one; it can be changed later.)*

**Language:** English

**Detailed description** (16,000 char max)

```
Hold Ctrl+Space. Speak. Release. Your words appear exactly where you were typing.

Kalam is push-to-talk dictation that runs speech recognition entirely on your own computer. No cloud service, no account, no API key, no subscription. Your microphone audio and your transcripts never leave your device — turn on airplane mode and dictation keeps working.

HOW IT WORKS

• Click into any text field on any website
• Hold Ctrl+Space and speak (also configurable: Ctrl+Shift+Space, Right Ctrl, F8 — and F9 always works as a fallback)
• Release the key — your transcript is inserted at the cursor
• No text field focused? The transcript goes to your clipboard instead

WHY ON-DEVICE MATTERS

Most dictation tools stream your voice to a server. Kalam does not have a server. Speech models run inside the extension using WebGPU (with a multi-threaded CPU fallback), so:

• Your voice is never uploaded, never stored, never used to train anything
• It works on flights, in dead zones, and on locked-down networks
• There is nothing to subscribe to and no usage quota
• You can verify all of it — Kalam is open source under the MIT license

CHOOSE YOUR ENGINE

Download only what you want, and delete any of it from the Models tab:

• Cohere Transcribe (~1.2 GB) — top accuracy, 14 languages including Arabic; needs a GPU
• Whisper Large v3 Turbo (~600 MB) — around 100 languages
• Whisper Base (~80 MB) — light and CPU-friendly, the fastest way to get started
• Parakeet CTC 0.6B — English only, very fast, architecturally unable to hallucinate text
• Gemma 4 E2B (~3 GB) — experimental engine, and optional transcript polish for spoken punctuation and cleanup

"Auto" measures your hardware and picks for you, downgrading automatically if a model turns out to be too slow on your machine.

PRIVACY, VERIFIABLY

• The speech runtime and its WebAssembly binaries ship inside the extension — no CDN calls at runtime
• The only network request Kalam ever makes is the one-time model download from huggingface.co. After that you can go offline permanently
• The microphone is opened only while you hold the key and released the instant you let go — Chrome's own recording indicator confirms it
• No analytics, no telemetry, no crash reporting, no ads, no identifiers
• Web pages get nothing: they cannot reach your microphone through Kalam, read its status, or spoof its interface
• Full source: https://github.com/madforstrength/kalam

SETUP

1. Install, then click the Kalam toolbar icon and allow microphone access (choose the persistent "while visiting this site" option)
2. Open the Models tab and download an engine — Whisper Base is the quick start, Cohere Transcribe is the accuracy pick on a GPU
3. Click into any text field, hold Ctrl+Space, and speak

Requires Chrome 124 or later. Works best where Chrome can use your GPU (check chrome://gpu for WebGPU); otherwise it falls back to multi-threaded CPU inference, which is slower but works.

BETA

Kalam works end-to-end and has been hardened against a long list of real-world failures, but it has been tested on a limited range of hardware. If something misbehaves on your machine, please open an issue with your OS and GPU — that feedback is exactly what this stage is for.

Kalam (Arabic: كلام) means "speech".
```

---

## Privacy practices tab

**Single purpose description**

```
Kalam has one purpose: to transcribe the user's speech into text and insert it into the text field they are typing in. The user holds a hotkey, speaks, and releases it; speech recognition runs locally inside the extension and the resulting text is inserted at the caret (or copied to the clipboard if no field is focused).
```

**Permission justifications**

`host permissions (<all_urls>)`
```
Dictation must insert transcribed text into whatever text field the user is currently typing in, on any site they choose to dictate on. The extension cannot know in advance which sites a user will dictate on, so it needs access to all of them. activeTab is not sufficient: it only grants access after the user clicks the extension's toolbar icon, whereas Kalam is driven by a hotkey the user presses while typing in the page. The content script only listens for the dictation hotkey, shows a small status overlay, and writes the transcript at the caret. It never reads page content, and nothing from the page is transmitted anywhere — the extension has no server and makes no network requests other than the one-time model download from huggingface.co.
```

`offscreen`
```
Microphone capture and speech recognition need a document with DOM and WebGPU access that outlives the service worker. Kalam uses an offscreen document to call getUserMedia and run the speech recognition worker. This also keeps the audio inside a single extension-private context: the recorded audio never crosses the extension messaging boundary, only the finished text does.
```

`storage`
```
Stores the user's settings (chosen engine, language, hotkey, transcript polish on/off) and short-lived per-dictation state such as which tab requested the current dictation, so the transcript is delivered back to the right place after the service worker restarts.
```

`unlimitedStorage`
```
Speech recognition models are large (80 MB to 3 GB depending on the engine the user chooses) and are cached on disk via the Cache API so they only download once and dictation keeps working offline. This exceeds the default storage quota. The user can delete any cached model from the extension's Models tab.
```

`scripting`
```
On install and on update, Kalam injects its content script into already-open tabs so dictation works there without requiring the user to reload every tab. It injects only the extension's own bundled content script.
```

**Remote code:** No, I am not using remote code.

> Note for the reviewer if asked: the extension downloads machine-learning
> *model weights* (ONNX tensors, plus tokenizer/config JSON) from
> huggingface.co. These are data files consumed by the bundled ONNX Runtime,
> not scripts. All executable code — including the ONNX Runtime WebAssembly
> binaries in `ort/` — ships inside the package. Verified: transformers.js's
> default CDN path for those binaries is overridden at worker startup
> (`src/asr-worker.js`, `env.backends.onnx.wasm.wasmPaths`) to point at the
> extension's own `ort/` directory.

**Data usage — collection disclosures**

Check **nothing**. Every category is "not collected":

| Category | Collected? |
|---|---|
| Personally identifiable information | No |
| Health information | No |
| Financial and payment information | No |
| Authentication information | No |
| Personal communications | No |
| Location | No |
| Web history | No |
| User activity | No |
| Website content | No |

Then tick all three certifications:
- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL**

```
https://madforstrength.github.io/kalam/privacy.html
```

---

## Assets

**Screenshots** (`store/screenshots/`, all 1280×800 PNG — upload in this order)

1. `1-listening.png` — hotkey held, "Listening… release to insert" overlay
2. `2-transcript.png` — transcript inserted into the page
3. `3-offline.png` — same thing working with the internet disconnected

**Store icon:** 128×128 — `src/icons/icon128.png`

**Optional, not blocking submission:** small promo tile 440×280, marquee
1400×560, and a YouTube URL. The demo clips in `tools/demo/` are the raw
material for a promo video if you want one later.

---

## Distribution tab

- **Visibility:** Public
- **Distribution:** All regions
- **Pricing:** Free

The listing text leads with the beta caveat and points at the issue tracker,
so the "tested on limited hardware" expectation is set on the store page
itself rather than discovered in a review.
