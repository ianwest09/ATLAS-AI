// ─── IndexedDB storage layer ──────────────────────────────────────────────
// Stores: conversations, assistants, providers, catalogue, meta.
// Falls back to an in-memory Map when IndexedDB is unavailable (tests/SSR),
// so the app logic is testable without a browser database.

export type StoreName = 'conversations' | 'assistants' | 'providers' | 'catalogue' | 'meta' | 'localModels';

const DB_NAME = 'atlas-ai';
const DB_VERSION = 2;

const memory = new Map<string, Map<string, unknown>>();
const memStore = (s: string) => {
  if (!memory.has(s)) memory.set(s, new Map());
  return memory.get(s)!;
};

const hasIDB = () => typeof indexedDB !== 'undefined';

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of ['conversations', 'assistants', 'providers', 'catalogue', 'meta', 'localModels'] as StoreName[]) {
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        t.oncomplete = () => db.close();
      }),
  );
}

export async function dbPut<T extends { id: string }>(store: StoreName, value: T): Promise<T> {
  if (!hasIDB()) {
    memStore(store).set(value.id, value);
    return value;
  }
  await tx(store, 'readwrite', (s) => s.put(value));
  return value;
}

export async function dbGet<T>(store: StoreName, id: string): Promise<T | undefined> {
  if (!hasIDB()) return memStore(store).get(id) as T | undefined;
  return tx<T | undefined>(store, 'readonly', (s) => s.get(id) as IDBRequest<T | undefined>);
}

export async function dbAll<T>(store: StoreName): Promise<T[]> {
  if (!hasIDB()) return [...memStore(store).values()] as T[];
  return tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
}

export async function dbDelete(store: StoreName, id: string): Promise<void> {
  if (!hasIDB()) {
    memStore(store).delete(id);
    return;
  }
  await tx(store, 'readwrite', (s) => s.delete(id));
}

export async function dbClear(store: StoreName): Promise<void> {
  if (!hasIDB()) {
    memStore(store).clear();
    return;
  }
  await tx(store, 'readwrite', (s) => s.clear());
}

/** Meta helpers (single-row settings / catalogue timestamps). */
export const metaGet = <T>(key: string) => dbGet<T>('meta', key);
export const metaSet = (key: string, value: unknown) =>
  dbPut('meta', { id: key, value } as { id: string });

export async function wipeAll(): Promise<void> {
  for (const s of ['conversations', 'assistants', 'providers', 'catalogue', 'meta', 'localModels'] as StoreName[]) {
    await dbClear(s);
  }
}
