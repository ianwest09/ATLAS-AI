# Local inference on Redmi Note 10 Pro — honest research (Phase 5)

**The hard truth:** a browser PWA cannot independently run arbitrary GGUF
models in the background. What *is* possible, in order of realism:

## 1. PWA → local engine endpoint (built in ATLAS today ✅)
ATLAS's built-in provider type “Local engine” talks OpenAI-compatible
`POST /v1/chat/completions` (streaming SSE) to an engine you control:
- **llama.cpp server** (`llama-server -m model.gguf --port 8080`) — on the
  same PC/LAN, or on the phone itself via Termux.
- **Atomic Chat / LM Studio** desktop apps — one compatible provider among many;
  ATLAS does not depend on them.
- On-phone: Termux + a small GGUF (Q4_K_M 1–3B fits comfortably in 6 GB RAM;
  expect slow ~5–15 tok/s on Snapdragon 732G — fine for chat, not for speed).

Caveat to verify on-device: an HTTPS-installed PWA fetching
`http://127.0.0.1:8080` — Chrome treats loopback as trustworthy, but confirm
on the Redmi; if blocked, serve the engine with `--api-key` over the LAN or
use the APK (below), where mixed-content rules differ.

## 2. In-browser GGUF (WebGPU/WASM) — later experiment, not promised
Projects like llama.cpp-WASM/WebLLM run models inside the tab. Real limits
on this phone: WebGPU maturity on Android Chrome, Adreno 618 GPU, tab memory
caps, thermal throttling, and model download/store size in the browser.
Worth a time-boxed spike in a later phase with a tiny model; ATLAS will
never *simulate* inference or label a cloud reply as “local”.

## 3. APK + native runtime (Phase 12 path) ✅ most promising for true on-device
A Capacitor-wrapped APK (built by GitHub Actions, no Android Studio needed)
can bridge to a native llama.cpp Android library — real GGUF on-device,
GPU/CPU threads, background-friendly. PWA remains the instant path; APK is
the power path.

## Model sizing guidance for 6 GB RAM
- 1–3B Q4: comfortable, recommended starting point.
- 7–8B Q4 (~4.5 GB): borderline with Android + browser resident; try with
  low context (4k), expect heat.
- Quantisation/activity/memory estimates belong in the Models UI once a
  local model registry lands (Phase 5 implementation issue IAN-74).
