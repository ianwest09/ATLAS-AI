# ATLAS AI — Architecture (Phase 1)

Owner: Ian West · Target device: Xiaomi Redmi Note 10 Pro (Snapdragon 732G, 6/8 GB RAM, Android 11–13)
Development: 100% cloud — Arena sandbox + GitHub. **No desktop, Android Studio, Docker, Node or Python needed locally.**

## Environment inspection (26 Dec 2026)

| Item | Finding |
|---|---|
| Repo | `ianwest09/ATLAS-AI` (private), branch `arena/f1f8e71c-atlas-ai` |
| Sandbox | Node v22.22.3, npm 10.9.8, Python 3.11, `gh` logged in as ianwest09 |
| Stack | React 18 + TypeScript + Vite 5 + Tailwind CSS 4, `vite-plugin-pwa` (Workbox), Vitest |
| Bundle | 193 kB JS / 62 kB gzip, 14 kB CSS — precache ≈ 207 kB. Deliberately light for the Redmi. |

## Module map (`src/`)

```
lib/types.ts        Domain types: ProviderProfile, Assistant, Conversation,
                    CatalogueEntry, McpServerConfig, ResolvedModel
lib/db.ts           IndexedDB (conversations/assistants/providers/catalogue/meta)
                    + in-memory fallback for tests
lib/vault.ts        WebCrypto credential vault: PBKDF2 (210k) → AES-GCM.
                    Only ciphertext touches IndexedDB. Locked by default.
lib/providers.ts    OpenAI-compatible adapters (Groq, OpenRouter, HF router,
                    custom, local llama.cpp/Atomic Chat/LM Studio engines).
                    SSE streaming, timeout, honest errors. No hard-coded model.
lib/router.ts       Model resolution: conversation pin > assistant pin >
                    settings default > first configured (labelled). Never
                    silently switches; history survives model switches.
lib/catalogue.ts    Free APIs importer — see below.
lib/ssrf.ts         Outbound URL guard (HTTPS-only remote; private/LAN only
                    on opt-in; cloud-metadata always blocked).
lib/mcp.ts          MCP registry + JSON-RPC over HTTP. STDIO honestly
                    reported as impossible in a browser.
lib/markdown.ts     Tiny safe renderer: HTML escaped first, then a small
                    allow-list (bold/code/lists/https links). No XSS surface.
lib/assistants.ts   Seeded built-in ATLAS research assistant + factory.
App.tsx             Mobile UI: Chat / Models / APIs / Tools / Assistants / Settings
                    (bottom nav, ≥44px touch targets, dark + light themes).
```

## Free APIs catalogue — verified, not assumed

The site <https://free-apis.github.io> (repo `Free-APIs/Free-APIs.github.io`)
was inspected: its Browse page fetches **`https://api.publicapis.org/entries`**
at runtime and renders `API / Description / Link / Auth / Cors / HTTPS / Category`.
ATLAS imports that endpoint directly, normalises/dedupes rows, caches them in
IndexedDB, and **keeps the last good catalogue offline** (labelled with its
import time). A manual JSON import exists because publicapis.org is
intermittently unavailable and because *listed ≠ free, live, or CORS-enabled*.

## Security model & honest limits

- API keys: encrypted at rest only when the owner sets a vault passphrase;
  otherwise session-only in memory. Keys are never put into conversation
  export files, prompts, or logs.
- SSRF guard blocks metadata IPs and, by default, private/LAN hosts;
  LAN access is opt-in (needed for local engines) and metadata stays blocked.
  Browser JS cannot fully prevent DNS-rebinding — mitigated by the opt-in
  toggle and HTTPS-only remote rule, documented here rather than hidden.
- Model output is treated as untrusted text (escaped before rendering).
- What this does **not** do: protect against malware already running on the
  device, or recover a forgotten vault passphrase (by design — re-enter keys).

## Sync (later, optional — never mandatory)

App works fully account-free today. Planned optional sync: Supabase
(auth + Postgres) or a Cloudflare Worker, with the same vault encryption
(client-side) before anything leaves the phone. No sync backend exists yet;
nothing pretends otherwise.

## Phase status (honest)

| Phase | State |
|---|---|
| 1 Foundation | ✅ Scaffold, types, storage, vault, docs, CI (27 tests after 26 Dec tool-loop increment) |
| 2 Mobile UI + PWA | ✅ Shell in this commit (installable manifest/SW, 6 tabs, themes); polish ongoing |
| 3 Conversations + IndexedDB | ✅ CRUD/search/export in this commit |
| 4 Cloud providers + router | ✅ OpenAI-compatible streaming + `/models` diagnostics (detailed test result, model-list picker/switcher in Models tab); **live chat/model-list verification on the phone with owner's free key still pending** |
| 5 Local inference | ◐ GGUF registry (filename parsing, RAM estimates for 6 GB) + engine-endpoint provider built; in-browser GGUF still a later experiment |
| 6 Catalogue importer | ✅ Import/search/filter/offline cache in this commit; live import unverified from sandbox (network allowlist) — works from the phone's browser |
| 7 API integration framework | ◐ Confirm-before-run REST runner (SSRF-checked, size-capped) + availability checks in |
| 8 MCP framework | ◐ Registry + `tools/list` + confirm-before-call `tools/call` + **model-driven loop**: opt-in Tools toggle offers enabled servers' tools to tool-capable models, every call confirmed, max 4 rounds, results shown in-reply; live tool-loop test on phone pending |
| 9 ATLAS assistant | ◐ Seeded with anti-fabrication/source-labelling prompt; research workflow/tools next |
| 10 Security + offline | ◐ Vault/SSRF/offline UI in; hardening audit ongoing |
| 11 Testing/perf | ◐ 27 unit tests green, bundle budget met; Redmi device checklist in `TESTING.md` |
| 12 APK via GitHub Actions | 📄 Workflow + guide in `ANDROID.md` (manual trigger, experimental — not yet run) |

Linear tracking: project **ATLAS AI** → issues IAN-73 … IAN-84 (Phases 6,5,4,3,1,2,9,11,12,8,10,7).

## Connectors status (inspected 26 Dec 2026)

- **Linear** ✅ Project + 12 phase issues created.
- **Notion** — search for “ATLAS AI” returned nothing; no ATLAS pages exist yet.
- **Vercel** — connector token lacks project-deploy permission (denied); not used.
- **GitHub Pages** ✅ **Live:** https://ianwest09.github.io/ATLAS-AI/ — repo made public,
  Pages enabled (source: GitHub Actions); only `main` may publish (github-pages
  environment policy), so feature branches run CI only and merging to `main` deploys.
- **Supabase** — 6 existing projects visible, none are ATLAS (sync is a later phase).
- **GitHub** ✅ repo + CLI working — this is the source of truth.
- Figma / Google (Drive, Docs, Sheets, Slides, Calendar) / Dropbox — connected;
  not yet holding ATLAS content. Intended uses: Figma = UI reference,
  Drive/Dropbox = backups, Google Docs/Sheets = catalogue notes, Calendar = milestones.
