// ─── Free APIs catalogue importer ─────────────────────────────────────────
// Verified against the Free-APIs.github.io source (Dec 2026): their site
// fetches https://api.publicapis.org/entries at runtime and renders fields
// API / Description / Link / Auth / Cors / HTTPS / Category.
// ATLAS imports that same endpoint, normalises rows, caches them in
// IndexedDB, and keeps the last good catalogue when offline. A manual JSON
// import is supported because publicapis.org is intermittently down and
// not every listed API is free, live, or CORS-enabled — the UI says so.

import type { CatalogueEntry } from './types';

export const CATALOGUE_URL = 'https://api.publicapis.org/entries';

interface RawEntry {
  API?: unknown;
  Description?: unknown;
  Auth?: unknown;
  HTTPS?: unknown;
  Cors?: unknown;
  Link?: unknown;
  Category?: unknown;
}

const slug = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'api';

export function normaliseEntry(raw: RawEntry): CatalogueEntry | null {
  const api = typeof raw.API === 'string' ? raw.API.trim() : '';
  const link = typeof raw.Link === 'string' ? raw.Link.trim() : '';
  if (!api || !link) return null;
  const category = typeof raw.Category === 'string' && raw.Category.trim() ? raw.Category.trim() : 'Uncategorised';
  return {
    id: `${slug(category)}:${slug(api)}`,
    api,
    description: typeof raw.Description === 'string' ? raw.Description.trim() : '',
    auth: typeof raw.Auth === 'string' ? raw.Auth.trim() : '',
    https: raw.HTTPS === true,
    cors: typeof raw.Cors === 'string' ? raw.Cors.trim().toLowerCase() : 'unknown',
    link,
    category,
  };
}

/** Parse publicapis payload ({count, entries:[…]}) or a bare array. */
export function parseCataloguePayload(payload: unknown): CatalogueEntry[] {
  const rows: RawEntry[] = Array.isArray(payload)
    ? (payload as RawEntry[])
    : Array.isArray((payload as { entries?: unknown })?.entries)
      ? ((payload as { entries: RawEntry[] }).entries)
      : [];
  const seen = new Map<string, CatalogueEntry>();
  for (const r of rows) {
    const e = normaliseEntry(r ?? {});
    if (e) seen.set(e.id, e);
  }
  return [...seen.values()].sort((a, b) => a.category.localeCompare(b.category) || a.api.localeCompare(b.api));
}

export interface CatalogueFilter {
  query?: string;
  category?: string; // 'all' = any
  auth?: string; // 'all' | 'none' | 'apiKey' | 'OAuth' | 'any'
  httpsOnly?: boolean;
  cors?: string; // 'all' | 'yes' | 'no' | 'unknown'
}

export function filterCatalogue(entries: CatalogueEntry[], f: CatalogueFilter): CatalogueEntry[] {
  const q = (f.query ?? '').trim().toLowerCase();
  return entries.filter((e) => {
    if (q && !`${e.api} ${e.description} ${e.category}`.toLowerCase().includes(q)) return false;
    if (f.category && f.category !== 'all' && e.category !== f.category) return false;
    if (f.httpsOnly && !e.https) return false;
    if (f.cors && f.cors !== 'all' && e.cors !== f.cors) return false;
    if (f.auth && f.auth !== 'all') {
      if (f.auth === 'none' && e.auth !== '') return false;
      if (f.auth === 'any' && e.auth === '') return false;
      if (f.auth !== 'none' && f.auth !== 'any' && e.auth.toLowerCase() !== f.auth.toLowerCase()) return false;
    }
    return true;
  });
}

export function catalogueCategories(entries: CatalogueEntry[]): string[] {
  return [...new Set(entries.map((e) => e.category))].sort();
}

/** Fetch + parse the live catalogue. Throws on network/HTTP errors so the
 *  caller can keep (and label) the previously cached catalogue. */
export async function fetchCatalogue(timeoutMs = 20_000): Promise<CatalogueEntry[]> {
  const res = await fetch(CATALOGUE_URL, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Catalogue endpoint returned HTTP ${res.status}.`);
  const json = (await res.json()) as unknown;
  const entries = parseCataloguePayload(json);
  if (!entries.length) throw new Error('Catalogue response contained no usable entries.');
  return entries;
}
