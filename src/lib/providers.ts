// ─── Provider adapters (OpenAI-compatible chat completions) ───────────────
// One adapter covers Groq, OpenRouter, Hugging Face router, OpenAI, custom
// gateways, and local engines (llama.cpp server, Atomic Chat, LM Studio) —
// they all expose POST {baseUrl}/chat/completions with SSE streaming.
// ATLAS is independent of Atomic Chat; a local engine is just one provider
// the user may add. No provider or model is ever hardcoded as mandatory.

import type { Message, OpenAiToolDefinition, ProviderProfile } from './types';
import { validateOutboundUrl } from './ssrf';

export interface ProviderPreset {
  id: string;
  name: string;
  kind: ProviderProfile['kind'];
  baseUrl: string;
  modelHint: string;
  needsKey: boolean;
  note: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'groq',
    name: 'Groq',
    kind: 'openai-compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    modelHint: 'llama-3.3-70b-versatile',
    needsKey: true,
    note: 'Fast free tier. Key from console.groq.com.',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    kind: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelHint: 'meta-llama/llama-3.3-70b-instruct:free',
    needsKey: true,
    note: 'Many models incl. :free variants. Key from openrouter.ai.',
  },
  {
    id: 'huggingface',
    name: 'Hugging Face Router',
    kind: 'openai-compatible',
    baseUrl: 'https://router.huggingface.co/v1',
    modelHint: 'meta-llama/Llama-3.1-8B-Instruct',
    needsKey: true,
    note: 'HF Inference router, OpenAI-compatible chat endpoint.',
  },
  {
    id: 'local-engine',
    name: 'Local engine (llama.cpp / Atomic Chat / LM Studio)',
    kind: 'local-engine',
    baseUrl: 'http://127.0.0.1:8080/v1',
    modelHint: 'local-model',
    needsKey: false,
    note: 'Runs on this phone or same Wi-Fi. See docs/LOCAL_INFERENCE.md. On the phone itself use Termux llama.cpp or an engine app that serves :8080/v1.',
  },
  {
    id: 'custom',
    name: 'Custom OpenAI-compatible',
    kind: 'openai-compatible',
    baseUrl: 'https://your-gateway.example.com/v1',
    modelHint: 'model-id',
    needsKey: true,
    note: 'Any OpenAI-compatible endpoint, incl. Cloudflare Workers AI gateway (add your account path before /chat/completions via a Worker) and censored/uncensored open-weight hosts.',
  },
];

export function chatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
}
export function modelsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/models`;
}

/** One message in OpenAI wire format (chat completions / tool results). */
export interface WireMessage {
  role: string;
  content?: string | null;
  tool_calls?: ToolCallRequest[];
  tool_call_id?: string;
}

export interface ToolCallRequest {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

/** Convert stored conversation messages to wire format (system first). */
export function toWireMessages(messages: Message[], systemPrompt?: string): WireMessage[] {
  return [
    ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
    ...messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role,
        content:
          m.content +
          (m.attachments?.length
            ? `\n\n[Attachments: ${m.attachments.map((a) => a.name).join(', ')}]${m.attachments.some((a) => a.textExcerpt) ? '\n' + m.attachments.map((a) => a.textExcerpt ?? '').join('\n---\n') : ''}`
            : ''),
      })),
  ];
}

export interface ChatCompletionResult {
  content: string;
  toolCalls: ToolCallRequest[];
  finishReason: string | null;
}

/** Parse a non-streaming chat completion (content + requested tool calls). */
export function parseChatCompletionResponse(json: unknown): ChatCompletionResult {
  const choice = (json as { choices?: Array<Record<string, unknown>> })?.choices?.[0];
  const msg = (choice?.message ?? {}) as { content?: unknown; tool_calls?: unknown };
  const content = typeof msg.content === 'string' ? msg.content : '';
  const toolCalls: ToolCallRequest[] = [];
  if (Array.isArray(msg.tool_calls)) {
    for (const raw of msg.tool_calls) {
      const tc = raw as { id?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown } };
      const name = typeof tc.function?.name === 'string' ? tc.function.name : '';
      if (!name) continue;
      toolCalls.push({
        id: typeof tc.id === 'string' && tc.id ? tc.id : `call-${toolCalls.length}`,
        type: 'function',
        function: {
          name,
          arguments: typeof tc.function?.arguments === 'string' && tc.function.arguments ? tc.function.arguments : '{}',
        },
      });
    }
  }
  return { content, toolCalls, finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null };
}

/** Parse GET /models payloads ({data:[{id}]}) into sorted unique ids. */
export function parseModelsPayload(json: unknown): string[] {
  const data = (json as { data?: Array<{ id?: unknown }> })?.data;
  if (!Array.isArray(data)) return [];
  const ids = data.map((m) => (typeof m?.id === 'string' ? m.id : '')).filter(Boolean);
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

/** Human explanation for common HTTP failures. Empty for unmapped codes. */
export function httpErrorHint(status: number): string {
  switch (status) {
    case 401: return 'Authentication failed — the API key is missing, invalid, expired, or belongs to a different provider.';
    case 402: return 'Payment required — this model/route needs provider credits; try a :free model instead.';
    case 403: return 'Forbidden — the key lacks permission or access to this model.';
    case 404: return 'Not found — check the model ID exists on this provider (use its model list).';
    case 429: return 'Rate limited — wait a moment, then try again (or another model).';
    default: return '';
  }
}

/**
 * OpenRouter's GET /models is public, so a successful listing does NOT prove
 * the key works. Its GET /auth/key requires a valid key — probe that too.
 * Returns a problem description, or null when the key checks out.
 */
export function openRouterKeyProblem(status: number, body: string): string | null {
  if (status >= 200 && status < 300) return null;
  const hint = httpErrorHint(status);
  return `the API key check failed (HTTP ${status})${hint ? ` — ${hint}` : ''} ${body.slice(0, 160)}`.trim();
}

/** Extract a delta text chunk from one SSE `data:` payload. Exported for tests. */
export function parseSseDelta(payload: string): string | null {
  const trimmed = payload.trim();
  if (!trimmed || trimmed === '[DONE]') return null;
  try {
    const json = JSON.parse(trimmed) as {
      choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
    };
    const c = json.choices?.[0];
    return c?.delta?.content ?? c?.message?.content ?? null;
  } catch {
    return null;
  }
}

/** Split a raw SSE buffer into complete `data:` payloads, returning leftovers. */
export function drainSseBuffer(buffer: string): { payloads: string[]; rest: string } {
  const lines = buffer.split(/\r?\n/);
  const last = lines.pop() ?? '';
  const payloads: string[] = [];
  for (const line of lines) {
    if (line.startsWith('data:')) payloads.push(line.slice(5).trim());
  }
  return { payloads, rest: last };
}

export interface ChatRequest {
  provider: ProviderProfile;
  apiKey?: string;
  messages: Message[];
  systemPrompt?: string;
  temperature?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  onToken?: (text: string) => void;
}

/**
 * Stream a chat completion. Yields cumulative assistant text.
 * Throws with a human-readable message on HTTP/timeout errors — never
 * fabricates a reply and never silently switches providers.
 */
export async function* streamChat(req: ChatRequest): AsyncGenerator<string> {
  const { provider } = req;
  const verdict = validateOutboundUrl(chatCompletionsUrl(provider.baseUrl), {
    allowPrivate: provider.kind === 'local-engine',
  });
  if (!verdict.ok) throw new Error(`Blocked endpoint: ${verdict.reason}`);

  const timeout = new AbortController();
  const ms = req.timeoutMs ?? 120_000;
  const timer = setTimeout(() => timeout.abort(new Error('Request timed out')), ms);
  const signal = req.signal ? AbortSignal.any([req.signal, timeout.signal]) : timeout.signal;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`;
  if (provider.baseUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = location.origin;
    headers['X-Title'] = 'ATLAS AI';
  }

  const wireMessages = toWireMessages(req.messages, req.systemPrompt);

  let res: Response;
  try {
    res = await fetch(verdict.url!, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: provider.modelId,
        messages: wireMessages,
        temperature: req.temperature ?? 0.7,
        stream: true,
      }),
    });
  } catch (e) {
    clearTimeout(timer);
    if (e instanceof DOMException && e.name === 'AbortError' && req.signal?.aborted) return;
    throw new Error(
      resErrorHint(e, provider) ?? 'Network error reaching provider.',
    );
  }

  if (!res.ok) {
    clearTimeout(timer);
    const body = await res.text().catch(() => '');
    const hint = httpErrorHint(res.status);
    throw new Error(`Provider returned HTTP ${res.status}.${hint ? ` ${hint}` : ''} ${body.slice(0, 240)}`);
  }
  if (!res.body) {
    clearTimeout(timer);
    // Non-streaming fallback (some local engines ignore stream:true)
    const json = (await res.json().catch(() => null)) as { choices?: Array<{ message?: { content?: string } }> } | null;
    const text = json?.choices?.[0]?.message?.content ?? '';
    if (text) yield text;
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let acc = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { payloads, rest } = drainSseBuffer(buffer);
      buffer = rest;
      for (const p of payloads) {
        const delta = parseSseDelta(p);
        if (delta) {
          acc += delta;
          req.onToken?.(delta);
          yield acc;
        }
      }
    }
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
  if (acc) yield acc;
}

function resErrorHint(e: unknown, provider: ProviderProfile): string | null {
  const msg = e instanceof Error ? e.message : String(e);
  if (/timed out|timeout/i.test(msg)) return `Request to ${provider.name} timed out.`;
  if (provider.kind === 'local-engine') {
    return `Could not reach the local engine at ${provider.baseUrl}. Is it running and on the same network? (${msg})`;
  }
  return `Could not reach ${provider.name}. Check connection/API key. (${msg})`;
}

export interface ProviderTestResult {
  status: 'online' | 'offline' | 'error';
  message: string;
  models: string[];
}

/** Best-effort GET /models probe with honest detail. Never guesses. */
export async function testProviderDetailed(
  provider: ProviderProfile,
  apiKey?: string,
  timeoutMs = 10_000,
): Promise<ProviderTestResult> {
  const verdict = validateOutboundUrl(modelsUrl(provider.baseUrl), {
    allowPrivate: provider.kind === 'local-engine',
  });
  if (!verdict.ok) return { status: 'error', message: `Blocked endpoint: ${verdict.reason}`, models: [] };
  try {
    const res = await fetch(verdict.url!, {
      method: 'GET',
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { status: 'error', message: `HTTP ${res.status}. ${body.slice(0, 200)}`.trim(), models: [] };
    }
    const json = await res.json().catch(() => null);
    const models = parseModelsPayload(json);
    if (provider.baseUrl.includes('openrouter.ai')) {
      if (!apiKey) {
        return { status: 'online', message: `Online — ${models.length} model(s) listed. Note: OpenRouter's listing is public; chat still needs a valid key.`, models };
      }
      try {
        const keyRes = await fetch(`${provider.baseUrl.replace(/\/+$/, '')}/auth/key`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(timeoutMs),
        });
        const problem = openRouterKeyProblem(keyRes.status, await keyRes.text().catch(() => ''));
        if (problem) return { status: 'error', message: `Models listed (${models.length}), but ${problem}`, models };
      } catch {
        return { status: 'online', message: `Online — ${models.length} model(s) listed (API-key check could not be completed).`, models };
      }
    }
    return {
      status: 'online',
      message: models.length ? `Online — ${models.length} model(s) listed.` : 'Online — endpoint reachable, but no models were listed.',
      models,
    };
  } catch (e) {
    return { status: 'offline', message: resErrorHint(e, provider) ?? 'Network error reaching provider.', models: [] };
  }
}

export async function testProvider(
  provider: ProviderProfile,
  apiKey?: string,
  timeoutMs = 10_000,
): Promise<'online' | 'offline' | 'error'> {
  return (await testProviderDetailed(provider, apiKey, timeoutMs)).status;
}

/** Fetch the provider's model list. Throws a human-readable error on failure. */
export async function fetchProviderModels(
  provider: ProviderProfile,
  apiKey?: string,
  timeoutMs = 10_000,
): Promise<string[]> {
  const r = await testProviderDetailed(provider, apiKey, timeoutMs);
  if (r.status !== 'online') throw new Error(r.message);
  return r.models;
}

export interface ChatOnceRequest {
  provider: ProviderProfile;
  apiKey?: string;
  messages: WireMessage[];
  tools?: OpenAiToolDefinition[];
  temperature?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * One non-streaming chat completion, optionally offering function tools.
 * Returns the model's text and any tool calls it requested. Used by the
 * MCP-in-chat loop; the caller executes tools (with confirmation) itself.
 */
export async function chatCompletionOnce(req: ChatOnceRequest): Promise<ChatCompletionResult> {
  const { provider } = req;
  const verdict = validateOutboundUrl(chatCompletionsUrl(provider.baseUrl), {
    allowPrivate: provider.kind === 'local-engine',
  });
  if (!verdict.ok) throw new Error(`Blocked endpoint: ${verdict.reason}`);

  const timeout = new AbortController();
  const ms = req.timeoutMs ?? 120_000;
  const timer = setTimeout(() => timeout.abort(new Error('Request timed out')), ms);
  const signal = req.signal ? AbortSignal.any([req.signal, timeout.signal]) : timeout.signal;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`;
  if (provider.baseUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = location.origin;
    headers['X-Title'] = 'ATLAS AI';
  }

  let res: Response;
  try {
    res = await fetch(verdict.url!, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: provider.modelId,
        messages: req.messages,
        temperature: req.temperature ?? 0.7,
        stream: false,
        ...(req.tools?.length ? { tools: req.tools, tool_choice: 'auto' } : {}),
      }),
    });
  } catch (e) {
    clearTimeout(timer);
    if (req.signal?.aborted) throw e;
    throw new Error(resErrorHint(e, provider) ?? 'Network error reaching provider.');
  }
  clearTimeout(timer);
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const hint = httpErrorHint(res.status);
    throw new Error(`Provider returned HTTP ${res.status}.${hint ? ` ${hint}` : ''} ${body.slice(0, 240)}`);
  }
  const json = await res.json().catch(() => null);
  if (!json) throw new Error('Provider returned a non-JSON response.');
  return parseChatCompletionResponse(json);
}
