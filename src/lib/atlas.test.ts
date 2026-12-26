import { describe, expect, it } from 'vitest';
import { parseCataloguePayload, filterCatalogue } from './catalogue';
import { validateOutboundUrl } from './ssrf';
import { drainSseBuffer, parseSseDelta } from './providers';
import { resolveModel } from './router';
import { renderMarkdown, escapeHtml } from './markdown';
import { createAtlasAssistant } from './assistants';
import { vaultUnlock, encryptSecret, decryptSecret, vaultLock, vaultIsUnlocked } from './vault';
import type { ProviderProfile, Settings } from './types';

const provider = (id: string): ProviderProfile => ({
  id,
  name: id,
  kind: 'openai-compatible',
  baseUrl: 'https://api.example.com/v1',
  modelId: `${id}-model`,
  capabilities: ['streaming'],
  status: 'unknown',
});

const settings: Settings = { theme: 'dark', defaultModelRef: null, allowPrivateEndpoints: true, requestTimeoutMs: 60000 };

describe('model router', () => {
  const p1 = provider('p1');
  const p2 = provider('p2');
  it('conversation pin wins over assistant and default', () => {
    const r = resolveModel({
      conversation: { modelRef: 'p2::special' } as never,
      assistant: { modelRef: 'p1::x' } as never,
      providers: [p1, p2],
      settings: { ...settings, defaultModelRef: 'p1::y' },
    });
    expect(r?.provider.id).toBe('p2');
    expect(r?.modelId).toBe('special');
    expect(r?.source).toBe('conversation');
  });
  it('assistant pin wins over default; default wins over first', () => {
    expect(resolveModel({ assistant: { modelRef: 'p2::m' } as never, providers: [p1, p2], settings })?.source).toBe('assistant');
    expect(
      resolveModel({ providers: [p1, p2], settings: { ...settings, defaultModelRef: 'p2::m' } })?.source,
    ).toBe('default');
    expect(resolveModel({ providers: [p1, p2], settings })?.source).toBe('first-available');
  });
  it('ignores stale refs to deleted providers instead of crashing', () => {
    const r = resolveModel({ conversation: { modelRef: 'gone::m' } as never, providers: [p1], settings });
    expect(r?.provider.id).toBe('p1');
  });
  it('returns null with no providers', () => {
    expect(resolveModel({ providers: [], settings })).toBeNull();
  });
});

describe('catalogue (Free APIs / publicapis shape)', () => {
  const parsed = parseCataloguePayload({
    count: 3,
    entries: [
      { API: 'Cat Facts', Description: 'Daily cat facts', Auth: '', HTTPS: true, Cors: 'yes', Link: 'https://catfact.ninja', Category: 'Animals' },
      { API: 'Bad Row', Description: 'no link' },
      { API: 'Weather', Description: 'wx', Auth: 'apiKey', HTTPS: false, Cors: 'no', Link: 'https://wx.example.com', Category: 'Weather' },
    ],
  });
  it('normalises and drops link-less rows', () => {
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ api: 'Cat Facts', https: true, cors: 'yes', auth: '' });
  });
  it('filters by query/auth/https/cors/category', () => {
    expect(filterCatalogue(parsed, { query: 'cat' })).toHaveLength(1);
    expect(filterCatalogue(parsed, { auth: 'none' }).map((e) => e.api)).toEqual(['Cat Facts']);
    expect(filterCatalogue(parsed, { httpsOnly: true })).toHaveLength(1);
    expect(filterCatalogue(parsed, { cors: 'no' })).toHaveLength(1);
    expect(filterCatalogue(parsed, { category: 'Weather' })).toHaveLength(1);
  });
});

describe('SSRF guard', () => {
  it('allows public https', () => expect(validateOutboundUrl('https://api.groq.com/openai/v1/models').ok).toBe(true));
  it('blocks cloud metadata always', () => {
    expect(validateOutboundUrl('http://169.254.169.254/latest/meta-data/', { allowPrivate: true }).ok).toBe(false);
  });
  it('blocks private hosts unless opted in', () => {
    expect(validateOutboundUrl('http://192.168.1.50:8080/v1/models').ok).toBe(false);
    expect(validateOutboundUrl('http://192.168.1.50:8080/v1/models', { allowPrivate: true }).ok).toBe(true);
    expect(validateOutboundUrl('http://127.0.0.1:8080/v1/models', { allowPrivate: true }).ok).toBe(true);
  });
  it('blocks remote http and credentialed URLs', () => {
    expect(validateOutboundUrl('http://api.example.com/v1').ok).toBe(false);
    expect(validateOutboundUrl('https://user:pass@api.example.com/v1').ok).toBe(false);
  });
});

describe('SSE parsing', () => {
  it('extracts deltas and ignores [DONE]/garbage', () => {
    expect(parseSseDelta('{"choices":[{"delta":{"content":"Hel"}}]}')).toBe('Hel');
    expect(parseSseDelta('[DONE]')).toBeNull();
    expect(parseSseDelta('not json')).toBeNull();
  });
  it('drains complete lines, keeps partial tail', () => {
    const { payloads, rest } = drainSseBuffer('data: {"a":1}\ndata: {"b":2}\ndata: {"c"');
    expect(payloads).toHaveLength(2);
    expect(rest).toContain('"c"');
  });
});

describe('markdown safety', () => {
  it('escapes raw HTML (no XSS from model output)', () => {
    const html = renderMarkdown('<script>alert(1)</script>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(escapeHtml('<b>')).toBe('&lt;b&gt;');
  });
  it('renders bold, code blocks and https links', () => {
    const html = renderMarkdown('**hi**\n\n```\n<x>\n```\n[docs](https://example.com)');
    expect(html).toContain('<strong>hi</strong>');
    expect(html).toContain('&lt;x&gt;');
    expect(html).toContain('href="https://example.com"');
  });
});

describe('ATLAS assistant seed', () => {
  it('is builtin and forbids fabrication', () => {
    const a = createAtlasAssistant();
    expect(a.builtin).toBe(true);
    expect(a.systemPrompt).toContain('Never fabricate');
  });
});

describe('vault', () => {
  it('round-trips a secret and never stores plaintext', async () => {
    const { saltB64 } = await vaultUnlock('correct horse battery');
    const blob = await encryptSecret('sk-secret-key-123');
    expect(JSON.stringify(blob)).not.toContain('sk-secret');
    // Re-unlock with persisted salt (new session) must still decrypt.
    vaultLock();
    expect(vaultIsUnlocked()).toBe(false);
    await expect(decryptSecret(blob)).rejects.toThrow();
    await vaultUnlock('correct horse battery', saltB64);
    await expect(decryptSecret(blob)).resolves.toBe('sk-secret-key-123');
    vaultLock();
  });
});
