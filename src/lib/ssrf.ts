// ─── Outbound URL guard (SSRF protection) ─────────────────────────────────
// ATLAS runs in a browser, so classic server-side SSRF is limited — but a
// malicious catalogue entry, MCP server URL, or pasted "custom provider"
// could still trick the phone into calling internal services (router admin,
// cloud metadata, home NAS). These rules are enforced before every
// user-configured outbound request:
//   • https only, except: loopback + RFC1918 LAN hosts when the user opts in
//     (needed for a phone-local llama.cpp / Atomic Chat engine).
//   • Cloud metadata endpoints are always blocked, opt-in or not.
//   • URLs with embedded credentials are rejected.
//   • Redirects are handled by fetch; note DNS-rebinding cannot be fully
//     prevented from browser JS — documented in docs/ARCHITECTURE.md.

const PRIVATE_V4 = [
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^127\./,
  /^169\.254\./,
  /^0\./,
];

const BLOCKED_HOSTS = new Set([
  '169.254.169.254', // cloud metadata
  'metadata.google.internal',
  'metadata',
  '0.0.0.0',
  '[::]',
  '::',
]);

export function isLoopbackOrPrivate(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1') return true;
  if (PRIVATE_V4.some((re) => re.test(h))) return true;
  if (/^f[cd]/i.test(h)) return true; // fc00::/7 unique-local IPv6 (approx)
  if (/\.local$/.test(h) || /\.lan$/.test(h) || /\.home$/.test(h)) return true;
  return false;
}

export interface UrlVerdict {
  ok: boolean;
  reason?: string;
  url?: URL;
}

export function validateOutboundUrl(raw: string, opts: { allowPrivate?: boolean } = {}): UrlVerdict {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, reason: 'Not a valid URL.' };
  }
  if (u.username || u.password) return { ok: false, reason: 'URLs with embedded credentials are not allowed.' };
  const host = u.hostname.toLowerCase();
  if (BLOCKED_HOSTS.has(host)) return { ok: false, reason: 'That host is blocked (cloud metadata / unspecified address).' };

  const priv = isLoopbackOrPrivate(host);
  if (priv) {
    if (!opts.allowPrivate) {
      return { ok: false, reason: 'Private/loopback hosts are disabled in Settings. Enable "Allow private endpoints" for a local engine.' };
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return { ok: false, reason: 'Only http/https are allowed.' };
    }
    return { ok: true, url: u };
  }
  if (u.protocol !== 'https:') {
    return { ok: false, reason: 'Remote endpoints must use HTTPS.' };
  }
  return { ok: true, url: u };
}
