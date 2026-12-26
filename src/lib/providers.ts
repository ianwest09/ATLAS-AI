// ─── Provider adapters (OpenAI-compatible chat completions) ───────────────
// One adapter covers Groq, OpenRouter, Hugging Face router, OpenAI, custom
// gateways, and local engines (llama.cpp server, Atomic Chat, LM Studio) —
// they all expose POST {baseUrl}/chat/completions with SSE streaming.
// ATLAS is independent of Atomic Chat; a local engine is just one provider
// the user may add. No provider or model is ever hardcoded as mandatory.

import type { Message, ProviderProfile } from './types';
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

  const wireMessages = [
    ...(req.systemPrompt ? [{ role: 'system', content: req.systemPrompt }] : []),
    ...req.messages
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
    throw new Error(`Provider returned HTTP ${res.status}. ${body.slice(0, 240)}`);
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

/** Best-effort GET /models probe. Reports honest status; never guesses. */
export async function testProvider(
  provider: ProviderProfile,
  apiKey?: string,
  timeoutMs = 10_000,
): Promise<'online' | 'offline' | 'error'> {
  const verdict = validateOutboundUrl(modelsUrl(provider.baseUrl), {
    allowPrivate: provider.kind === 'local-engine',
  });
  if (!verdict.ok) return 'error';
  try {
    const res = await fetch(verdict.url!, {
      method: 'GET',
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok ? 'online' : 'error';
  } catch {
    return 'offline';
  }
}
