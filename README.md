# ATLAS AI

**Independent, mobile-first AI platform** — local + cloud models, multiple
providers, a searchable Free APIs catalogue, MCP tools, custom assistants,
persistent offline conversations. Built entirely in the cloud (Arena + GitHub)
for the **Xiaomi Redmi Note 10 Pro** — no computer required, ever.

ATLAS does not depend on Atomic Chat. Atomic Chat / llama.cpp / LM Studio can
be connected as *one* local-engine provider among many. No model or provider
is hard-coded; censored and uncensored open-weight models are the owner's
choice via whatever endpoint they add.

## Install on your phone
Open the deployed HTTPS URL in Chrome → menu → **Install app**.
(or tap “Install app” in ATLAS when Chrome offers it.) Full guide: [`docs/ANDROID.md`](docs/ANDROID.md)

## Get a model in 2 minutes (free)
1. **Models tab → Groq** (console.groq.com, free key) or **OpenRouter**
   (openrouter.ai, free models available) — or a local engine on your Wi-Fi.
2. Paste key (+ set a vault passphrase in Settings to store it encrypted).
3. **Chat tab** → send. Replies stream; switching models keeps history.

## Develop (cloud only)
```bash
npm install
npm run dev      # Arena sandbox preview (0.0.0.0:5173)
npm test         # 16 unit tests
npm run build    # typecheck + production PWA build to dist/
```
GitHub Actions runs tests+build on every push (`.github/workflows/ci.yml`).
Deploy `dist/` to GitHub Pages, Cloudflare Pages, or Vercel (`vercel.json` included).

## Docs
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — modules, security model, phase status, connectors
- [`docs/LOCAL_INFERENCE.md`](docs/LOCAL_INFERENCE.md) — honest GGUF-on-Redmi research
- [`docs/ANDROID.md`](docs/ANDROID.md) — PWA + APK installation (phone-only)
- [`docs/TESTING.md`](docs/TESTING.md) — automated tests + Redmi manual checklist

Tracking: Linear project **ATLAS AI**, issues IAN-73…IAN-84 (Phases 1–12).
See the phase table in ARCHITECTURE for what is — and isn't — verified yet.
ATLAS never fabricates a reply, a source, or a “local” result.

License: MIT
