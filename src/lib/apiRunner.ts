// ─── Generic REST API runner (Phase 7) ────────────────────────────────────
// Runs ONE user-composed request after an explicit preview+confirm step in
// the UI. Catalogue entries are documentation, not executable endpoints, so
// the owner supplies/confirms the base URL (often via "Use as base" on an
// entry). Every request passes the SSRF guard; responses are size-capped;
// headers/keys are redacted from anything shown or stored.

import { validateOutboundUrl } from './ssrf';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

export interface ApiRequestSpec {
  url: string;
  method: HttpMethod;
  /** e.g. "q=owls&count=3" — appended as query string. */
  queryText?: string;
  bodyText?: string;
  timeoutMs?: number;
}

export interface ApiPreview {
  ok: boolean;
  reason?: string;
  finalUrl?: string;
  hasBody: boolean;
}

export interface ApiResult {
  ok: boolean;
  status: number;
  contentType: string;
  text: string;
  truncated: boolean;
  finalUrl: string;
  error?: string;
}

export const MAX_RESPONSE_CHARS = 20_000;

export function capText(text: string, max = MAX_RESPONSE_CHARS): { text: string; truncated: boolean } {
  return text.length > max
    ? { text: text.slice(0, max) + '\n…[truncated]', truncated: true }
    : { text, truncated: false };
}

export function previewRequest(spec: ApiRequestSpec, allowPrivate: boolean): ApiPreview {
  if (!HTTP_METHODS.includes(spec.method)) {
    return { ok: false, reason: `Method ${spec.method} is not allowed.`, hasBody: false };
  }
  const verdict = validateOutboundUrl(spec.url, { allowPrivate });
  if (!verdict.ok) return { ok: false, reason: verdict.reason, hasBody: false };
  const u = verdict.url!;
  if (spec.queryText?.trim()) {
    for (const pair of spec.queryText.split('&')) {
      const [k, v] = pair.split('=');
      if (k?.trim()) u.searchParams.set(k.trim(), (v ?? '').trim());
    }
  }
  const hasBody = ['POST', 'PUT', 'PATCH'].includes(spec.method) && !!spec.bodyText?.trim();
  if (hasBody) {
    try {
      JSON.parse(spec.bodyText!);
    } catch {
      return { ok: false, reason: 'Request body must be valid JSON (this runner sends JSON only).', hasBody };
    }
  }
  return { ok: true, finalUrl: u.toString(), hasBody };
}

export async function runApiRequest(
  spec: ApiRequestSpec,
  opts: { allowPrivate: boolean; apiKey?: string },
): Promise<ApiResult> {
  const preview = previewRequest(spec, opts.allowPrivate);
  if (!preview.ok) {
    throw new Error(preview.reason ?? 'Invalid request.');
  }
  const headers: Record<string, string> = { Accept: 'application/json, text/plain, */*' };
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
  const init: RequestInit = {
    method: spec.method,
    headers,
    signal: AbortSignal.timeout(spec.timeoutMs ?? 15_000),
  };
  if (preview.hasBody) {
    headers['Content-Type'] = 'application/json';
    init.body = spec.bodyText;
  }
  const res = await fetch(preview.finalUrl!, init);
  const raw = await res.text().catch(() => '');
  const capped = capText(raw);
  return {
    ok: res.ok,
    status: res.status,
    contentType: res.headers.get('content-type') ?? '',
    text: capped.text,
    truncated: capped.truncated,
    finalUrl: preview.finalUrl!,
  };
}
