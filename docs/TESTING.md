# Testing

## Automated (run in CI on every push)
- `npm test` — Vitest unit tests in `src/lib/atlas.test.ts`:
  model router precedence/stale-ref handling, catalogue
  normalise/filter (publicapis shape), SSRF guard (metadata/private/creds),
  SSE parsing, Markdown XSS escaping, ATLAS seed, vault encrypt/decrypt
  round-trip with re-unlock and locked-vault rejection.
- `npm run build` — `tsc --noEmit` + Vite production build (+ PWA precache).

**Last verified (26 Dec 2026, sandbox): 27/27 tests pass; build green
(root + `/ATLAS-AI/` subpath). Live at https://ianwest09.github.io/ATLAS-AI/
(fetched + rendered OK). New coverage: /models payload parsing, non-streaming
tool-call response parsing, MCP→OpenAI function-name mapping/lookup/limits.**

Live-endpoint probe (26 Dec): api.publicapis.org, api.groq.com and
openrouter.ai are unreachable from the Arena sandbox (network allowlist) —
live chat/import are therefore verified only via fixtures here and must be
confirmed in the phone browser with a real key.

## Manual checklist — Redmi Note 10 Pro (owner, ~10 min)
- [ ] Install PWA from home-screen icon; app opens full-screen.
- [ ] Add a free Groq or OpenRouter key (Models tab), Test → online.
- [ ] Send a chat message; reply streams; Stop works mid-stream.
- [ ] Switch model mid-conversation (Chat → Model selector); history intact.
- [ ] Airplane mode: open old chats, search, edit an assistant, search the
      API catalogue (after one online import); cloud send shows a clear
      offline error — never a fake reply.
- [ ] Set a vault passphrase, add a key, lock vault, restart app, unlock.
- [ ] Import catalogue; filter by Auth/HTTPS/CORS; open a Docs link.
- [ ] Export a conversation (.md) and all data (JSON); check no API key in files.
- [ ] Theme toggle dark ↔ light; text readable outdoors.

## Known unverified items
Live cloud chat (needs owner's free key), live catalogue import from the
sandbox (network allowlist blocks it; phone browser is the real test),
local-engine reachability from an HTTPS PWA to 127.0.0.1, and the
experimental APK workflow.
