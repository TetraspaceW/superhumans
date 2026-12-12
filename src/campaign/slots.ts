import { parseSave, type Campaign } from './state';

/**
 * Save slots, as many as you like. The game in progress autosaves to localStorage (`save` in state.ts); slots are
 * copies of it you make on purpose, kept in IndexedDB, which has room for far more of them than localStorage would.
 */

/** What the list of saved games shows about a slot, without reading the save itself. */
export interface SlotInfo {
  id: string;
  name: string;
  /** When it was last written, in ms since the epoch. */
  savedAt: number;
  day: number;
  renown: number;
  /** Who was on the roster. */
  roster: string[];
}

const DB = 'superhumans-saves';
/** SlotInfo, by id. */
const INFO = 'slots';
/** The saved campaign as JSON, by slot id. */
const DATA = 'saves';

let db: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(INFO, { keyPath: 'id' });
      req.result.createObjectStore(DATA);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((e) => {
    // Try again next time: it may have been something passing, like another tab upgrading the database.
    db = null;
    throw e;
  });
  return db;
}

/** Do `fn` in one transaction over both stores. Resolves with the result of the request it returns, once it commits. */
async function tx<T = void>(mode: IDBTransactionMode, fn: (info: IDBObjectStore, data: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const t = (await open()).transaction([INFO, DATA], mode);
  const req = fn(t.objectStore(INFO), t.objectStore(DATA));
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve(req?.result as T);
    t.onerror = t.onabort = () => reject(t.error);
  });
}

/** Every saved game, the most recent first. */
export async function listSlots(): Promise<SlotInfo[]> {
  const slots = await tx('readonly', (info) => info.getAll() as IDBRequest<SlotInfo[]>);
  return slots.sort((a, b) => b.savedAt - a.savedAt);
}

/** Save `c` as `name`: over the slot `id` if given, otherwise in a new one. */
export async function saveSlot(c: Campaign, name: string, id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`): Promise<SlotInfo> {
  const slot: SlotInfo = { id, name, savedAt: Date.now(), day: c.day, renown: c.renown, roster: c.roster.map((x) => x.name) };
  const raw = JSON.stringify(c);
  await tx('readwrite', (info, data) => {
    info.put(slot);
    data.put(raw, id);
  });
  return slot;
}

/** The campaign saved in a slot, or null if it's gone or can't be read. */
export async function loadSlot(id: string): Promise<Campaign | null> {
  const raw = await tx('readonly', (_, data) => data.get(id) as IDBRequest<string | undefined>);
  return raw ? parseSave(raw) : null;
}

export function deleteSlot(id: string): Promise<void> {
  return tx('readwrite', (info, data) => {
    info.delete(id);
    data.delete(id);
  });
}
