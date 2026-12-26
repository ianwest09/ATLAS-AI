// ─── Credential vault (WebCrypto) ─────────────────────────────────────────
// API keys are encrypted with AES-GCM under a key derived from the user's
// passphrase via PBKDF2 (210k iterations). Only {salt, iv, data} ciphertext
// touches IndexedDB. The salt is not secret and is stored in meta so the
// same passphrase re-derives the same key on this device. The derived
// CryptoKey lives in memory only — locking the vault makes saved keys
// unusable until the passphrase is entered again.
//
// Honest limits: protects keys at rest (lost device / copied database).
// Cannot protect against malware already running in the page. If no
// passphrase is set, keys are never persisted at all.

export interface EncryptedBlob {
  salt: string;
  iv: string;
  data: string;
}

let vaultKey: CryptoKey | null = null;
let vaultSalt: Uint8Array | null = null;

const b64 = (buf: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer)));

const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function vaultIsUnlocked(): boolean {
  return vaultKey !== null;
}

export function vaultLock(): void {
  vaultKey = null;
  vaultSalt = null;
}

/**
 * Unlock (or first-time setup). Pass the persisted salt b64 on later
 * unlocks; on first setup omit it and persist the returned salt.
 */
export async function vaultUnlock(passphrase: string, persistedSaltB64?: string | null): Promise<{ saltB64: string }> {
  if (!passphrase || passphrase.length < 6) {
    throw new Error('Passphrase must be at least 6 characters.');
  }
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('WebCrypto is unavailable here. Serve ATLAS over HTTPS (or localhost) to unlock the vault.');
  }
  vaultSalt = persistedSaltB64 ? unb64(persistedSaltB64) : crypto.getRandomValues(new Uint8Array(16));
  vaultKey = await deriveKey(passphrase, vaultSalt);
  return { saltB64: b64(vaultSalt) };
}

async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  // PBKDF2 base keys may only 'deriveKey' — the derived AES key gets encrypt/decrypt.
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: 210_000, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptSecret(plaintext: string): Promise<EncryptedBlob> {
  if (!vaultKey || !vaultSalt) throw new Error('Vault is locked. Set a passphrase in Settings first.');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    vaultKey,
    new TextEncoder().encode(plaintext),
  );
  return { salt: b64(vaultSalt), iv: b64(iv), data: b64(ct) };
}

export async function decryptSecret(blob: EncryptedBlob): Promise<string> {
  if (!vaultKey) throw new Error('Vault is locked.');
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: unb64(blob.iv) as BufferSource },
    vaultKey,
    unb64(blob.data) as BufferSource,
  );
  return new TextDecoder().decode(pt);
}

/** Verify a passphrase can decrypt a probe blob (used on unlock). */
export async function vaultCanDecrypt(blob: EncryptedBlob): Promise<boolean> {
  try {
    await decryptSecret(blob);
    return true;
  } catch {
    return false;
  }
}
