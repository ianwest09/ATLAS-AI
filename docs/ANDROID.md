# Installing ATLAS AI on Android — phone only, no computer

## Path A — PWA install (primary, works today)
1. Put ATLAS on HTTPS (GitHub Pages, Cloudflare Pages, or Vercel — see repo).
2. Open it in Chrome on the Redmi Note 10 Pro.
3. Browser menu (⋮) → **Install app** / **Add to Home screen** (or tap the
   in-app “Install app” button when Chrome offers it).
4. Launch from the home-screen icon — full-screen, offline-capable shell,
   chats stored on the phone.

## Path B — APK via GitHub Actions (Phase 12, experimental)
`.github/workflows/android.yml` is **manual-trigger only**
(Actions tab → “Build ATLAS APK (experimental)” → Run workflow).
It builds the web app, wraps it with Capacitor, and uploads a **debug**
APK artifact. Signing/release builds, and a verified end-to-end run, are
still outstanding — do not treat this as proven until a run is green and
the APK installs on-device.

Manual steps when it works: download the APK artifact from the workflow
run → open it → allow “install from this source” for your browser →
Install. Debug APKs are for personal sideloading only, never Play Store.

## Why both?
PWA = instant, update-free installs and offline shell. APK = the only path
to true on-device GGUF via a native runtime (see `LOCAL_INFERENCE.md`) and
to STDIO MCP bridges.
