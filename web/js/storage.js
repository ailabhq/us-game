// Device storage that never throws. A browser in private mode, a sandboxed frame or a full disk makes localStorage throw
// on any call (and, in some browsers, on the first touch of `localStorage` itself), and nothing here needs it badly
// enough to stop: a read answers null, a write answers false, and the caller carries on with what it has in memory.

/** A Storage held in memory: the stand-in for a browser that refuses localStorage, and a store that keeps nothing. */
export function memoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
  };
}

/** localStorage, or a memoryStorage when the browser refuses it. Call it once and keep the answer. */
export function deviceStorage() {
  try {
    const s = globalThis.localStorage;
    s.getItem("device:probe");
    return s;
  } catch {
    return memoryStorage();
  }
}

/** The JSON under `key`, or null when there is none, it is not JSON, or the storage refuses. */
export function readJson(storage, key) {
  try {
    return JSON.parse(storage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

/** Store `value` as JSON under `key`. False when the storage refuses, and then nothing was kept. */
export function writeJson(storage, key, value) {
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** Remove `key`. False when the storage refuses. */
export function forget(storage, key) {
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/** Every key now in the storage, as a list that stays put while the caller removes some. Empty when the storage refuses. */
export function keysOf(storage) {
  try {
    return Array.from({ length: storage.length }, (_, i) => storage.key(i));
  } catch {
    return [];
  }
}
