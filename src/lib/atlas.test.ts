import { describe, expect, it } from 'vitest';
import { parseCataloguePayload, filterCatalogue } from './catalogue';
import { validateOutboundUrl } from './ssrf';
import { drainSseBuffer, httpErrorHint, openRouterKeyProblem, parseChatCompletionResponse, parseModelsPayload, parseSseDelta } from './providers';
import { resolveModel } from './router';
import { renderMarkdown, escapeHtml } from './markdown';
import { createAtlasAssistant } from './assistants';
import { vaultUnlock, encryptSecret, decryptSecret, vaultLock, vaultIsUnlocked } from './vault';
import type { McpServerConfig, ProviderProfile, Settings } from './types';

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

import { describeLocalModel, parseGgufFilename, estimateRamGB } from './localModels';
import { previewRequest, capText } from './apiRunner';
import { buildOpenAiTools, parseToolCallText, parseToolDefs } from './mcp';

describe('local GGUF registry (Phase 5)', () => {
  it('parses params + quant from filenames', () => {
    expect(parseGgufFilename('llama-3.2-3B-Instruct-Q4_K_M.gguf')).toEqual({ paramsB: 3, quant: 'q4_k_m' }); // 3.2 = version, 3B = params
    expect(parseGgufFilename('phi-3.5b-q4_k_m.gguf').paramsB).toBe(3.5);
    expect(parseGgufFilename('mistral-7b-q5_k_m.gguf').paramsB).toBe(7);
    expect(parseGgufFilename('model.gguf')).toEqual({ paramsB: null, quant: null });
  });
  it('estimates RAM and warns when too big for 6GB', () => {
    expect(estimateRamGB(2e9)).toBeCloseTo(2.8, 1);
    const big = describeLocalModel('lm1', 'huge-70B-Q4_K_M.gguf', 40e9);
    expect(big.fitsNote).toContain('Too large');
    const small = describeLocalModel('lm2', 'tiny-1.5B-Q4_K_M.gguf', 1e9);
    expect(small.fitsNote).toContain('Comfortable');
  });
});

describe('API runner preview (Phase 7)', () => {
  it('builds final URL with query and validates JSON body', () => {
    const ok = previewRequest({ url: 'https://api.example.com/v1/search', method: 'GET', queryText: 'q=owls&count=3' }, false);
    expect(ok.ok).toBe(true);
    expect(ok.finalUrl).toContain('q=owls');
    const badBody = previewRequest({ url: 'https://api.example.com/v1/x', method: 'POST', bodyText: 'not json' }, false);
    expect(badBody.ok).toBe(false);
  });
  it('blocks metadata + private-by-default through the runner too', () => {
    expect(previewRequest({ url: 'http://169.254.169.254/', method: 'GET' }, true).ok).toBe(false);
    expect(previewRequest({ url: 'http://192.168.1.9:8080/x', method: 'GET' }, false).ok).toBe(false);
    expect(previewRequest({ url: 'http://192.168.1.9:8080/x', method: 'GET' }, true).ok).toBe(true);
  });
  it('caps long responses', () => {
    const capped = capText('x'.repeat(25_000));
    expect(capped.truncated).toBe(true);
    expect(capped.text.length).toBeLessThan(20_100);
  });
});

describe('MCP tool-call result parsing (Phase 8)', () => {
  it('extracts text content items', () => {
    expect(parseToolCallText({ content: [{ type: 'text', text: 'hello' }, { type: 'text', text: 'world' }] })).toBe('hello\nworld');
    expect(parseToolCallText({ structuredContent: { a: 1 } })).toContain('"a": 1');
  });
});

describe('provider model lists + tool-call responses (Phases 4/8)', () => {
  it('parses /models payloads: string ids, deduped and sorted', () => {
    expect(parseModelsPayload({ data: [{ id: 'b-model' }, { id: 'a-model' }, { id: 'b-model' }, { id: 42 }, {}] })).toEqual(['a-model', 'b-model']);
    expect(parseModelsPayload({})).toEqual([]);
    expect(parseModelsPayload(null)).toEqual([]);
  });
  it('parses a plain non-streaming completion', () => {
    const r = parseChatCompletionResponse({ choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }] });
    expect(r.content).toBe('hello');
    expect(r.toolCalls).toEqual([]);
    expect(r.finishReason).toBe('stop');
  });
  it('parses requested tool calls with argument/id fallbacks', () => {
    const r = parseChatCompletionResponse({
      choices: [{
        message: {
          content: null,
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'mcp_srv__search', arguments: '{"q":"owls"}' } },
            { type: 'function', function: { name: 'mcp_srv__ping' } },
            { type: 'function', function: {} },
          ],
        },
        finish_reason: 'tool_calls',
      }],
    });
    expect(r.toolCalls).toHaveLength(2);
    expect(r.toolCalls[0]).toEqual({ id: 'c1', type: 'function', function: { name: 'mcp_srv__search', arguments: '{"q":"owls"}' } });
    expect(r.toolCalls[1].id).toBe('call-1');
    expect(r.toolCalls[1].function.arguments).toBe('{}');
  });
});

describe('MCP → OpenAI tool definitions (Phase 8)', () => {
  const srv: McpServerConfig = { id: 'srv-1', name: 'Search', transport: 'http', url: 'https://mcp.example.com', enabled: true, discoveredTools: [] };
  it('parses full tool defs and drops nameless rows', () => {
    const defs = parseToolDefs({ tools: [
      { name: 'search.web', description: 'Web search', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } },
      { description: 'no name' },
    ] });
    expect(defs).toHaveLength(1);
    expect(defs[0]).toMatchObject({ name: 'search.web', description: 'Web search' });
    expect(defs[0].inputSchema).toMatchObject({ type: 'object' });
  });
  it('sanitises function names, keeps a server/tool lookup, caps at 64 chars', () => {
    const { tools, byFunctionName } = buildOpenAiTools([{ server: srv, tools: [
      { name: 'search.web', inputSchema: { type: 'object', properties: {} } },
      { name: 'search_web' },
      { name: 'x'.repeat(90) },
    ] }]);
    expect(tools[0].function.name).toBe('mcp_srv-1__search_web');
    expect(byFunctionName.get('mcp_srv-1__search_web')?.toolName).toBe('search.web');
    expect(tools[1].function.name).not.toBe(tools[0].function.name); // collision gets suffix
    expect(byFunctionName.get(tools[1].function.name)?.toolName).toBe('search_web');
    expect(tools[2].function.name.length).toBeLessThanOrEqual(64);
    expect(tools[1].function.parameters).toEqual({ type: 'object', properties: {} });
  });
});

describe('HTTP error hints + OpenRouter key check (Phase 4)', () => {
  it('explains common status codes in plain language', () => {
    expect(httpErrorHint(401)).toContain('Authentication failed');
    expect(httpErrorHint(402)).toContain('credits');
    expect(httpErrorHint(404)).toContain('model ID');
    expect(httpErrorHint(429)).toContain('Rate limited');
    expect(httpErrorHint(418)).toBe('');
  });
  it('flags an invalid OpenRouter key even though /models is public', () => {
    expect(openRouterKeyProblem(200, '{"data":{"usage":0}}')).toBeNull();
    const problem = openRouterKeyProblem(401, '{"error":{"message":"User not found."}}');
    expect(problem).toContain('HTTP 401');
    expect(problem).toContain('Authentication failed');
    expect(problem).toContain('User not found');
  });
});
