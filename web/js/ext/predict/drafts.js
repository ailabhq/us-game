// Drafts: a low, median and high held on this device, not yet a Forecast (#20 points 1 and 8). They live in
// localStorage under the Turn id and never leave the device. A Draft still here at the Turn's Lock is dropped.
//
// A Draft is {median, low, high}. `low` and `high` are null until the visitor opens a range, and then read as the
// median. A stored Draft always has low <= median <= high.

const PREFIX = "predict:drafts:";
const keyFor = (turn) => `${PREFIX}${turn}`;

export const roundTo = (v, decimals) => Number(v.toFixed(decimals));

const isNum = (x) => typeof x === "number" && Number.isFinite(x);

/** The Draft in its canonical shape, or null when it cannot be stored: no median, or low above median or high below. */
export function validDraft(d) {
  if (!d || !isNum(d.median)) return null;
  const low = d.low ?? null;
  const high = d.high ?? null;
  if ((low !== null && (!isNum(low) || low > d.median)) || (high !== null && (!isNum(high) || high < d.median))) return null;
  return { median: d.median, low, high };
}

/** low and high as the Forecast reads them. */
export const effective = (d) => ({ low: d.low ?? d.median, median: d.median, high: d.high ?? d.median });

/** Pull a range end that the median has crossed back to the median. */
export function normalize(d) {
  return {
    median: d.median,
    low: d.low === null ? null : Math.min(d.low, d.median),
    high: d.high === null ? null : Math.max(d.high, d.median),
  };
}

/** A click: the median moves, the range stays and follows it when the median crosses an end. */
export function withMedian(d, v) {
  return normalize({ median: v, low: d?.low ?? null, high: d?.high ?? null });
}

/** A drag from `center` to `v` opens a range that is the same distance on both sides. */
export function openRange(center, v, decimals) {
  const r = roundTo(Math.abs(v - center), decimals);
  return { median: center, low: roundTo(center - r, decimals), high: roundTo(center + r, decimals) };
}

/** Dragging the low handle: it stops at the median. Without a median there is nothing to drag. */
export function withLow(d, v) {
  return d ? { ...d, low: Math.min(v, d.median) } : null;
}

export function withHigh(d, v) {
  return d ? { ...d, high: Math.max(v, d.median) } : null;
}

/** Typing into a field. A low above the median, or a high below it, is refused (null), never clamped. */
export function withField(d, field, v) {
  if (field === "median") return withMedian(d, v);
  if (!d) return null;
  return validDraft({ ...d, [field]: v });
}

/** A Storage held in memory: what a page falls back on when the browser refuses localStorage, and what a Scenario uses so it keeps nothing. */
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

function read(storage, turn) {
  try {
    const blob = JSON.parse(storage.getItem(keyFor(turn)) ?? "null");
    if (blob?.v !== 1 || !isNum(blob.lockAt)) return null;
    return blob;
  } catch {
    return null;
  }
}

/** Remove every Turn's Drafts whose Lock has passed, whichever Turn this page shows. */
export function sweep(storage, now) {
  const stale = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const blob = read(storage, key.slice(PREFIX.length));
    if (!blob || blob.lockAt <= now) stale.push(key);
  }
  for (const key of stale) storage.removeItem(key);
}

/**
 * The Drafts of one Turn. `now()` is the clock in ms and `lockAt` the Turn's Lock in ms. Once the Lock has passed the
 * book is empty, its key is gone, and no write is taken.
 */
export function createDrafts({ storage, turn, lockAt, now = Date.now }) {
  let drafts = new Map();
  let skipped = new Set();
  const listeners = new Set();
  const closed = () => now() >= lockAt;

  const save = () => {
    try {
      if (drafts.size === 0 && skipped.size === 0) storage.removeItem(keyFor(turn));
      else storage.setItem(keyFor(turn), JSON.stringify({ v: 1, lockAt, drafts: Object.fromEntries(drafts), skipped: [...skipped] }));
    } catch {
      /* storage full or private mode: the Drafts stay in memory for this page */
    }
    for (const fn of listeners) fn();
  };

  const drop = () => {
    if (drafts.size === 0 && skipped.size === 0) return;
    drafts = new Map();
    skipped = new Set();
    save();
  };

  try {
    sweep(storage, now());
  } catch {
    /* unreadable storage: start empty */
  }
  const blob = closed() ? null : read(storage, turn);
  if (blob) {
    const held = blob.drafts && typeof blob.drafts === "object" && !Array.isArray(blob.drafts) ? blob.drafts : {};
    for (const [id, d] of Object.entries(held)) {
      const ok = validDraft(d);
      if (ok) drafts.set(id, ok);
    }
    const marked = Array.isArray(blob.skipped) ? blob.skipped : [];
    skipped = new Set(marked.filter((id) => typeof id === "string" && !drafts.has(id)));
  }

  return {
    turn,
    get(id) {
      if (closed()) drop();
      return drafts.get(id) ?? null;
    },
    isSkipped(id) {
      if (closed()) drop();
      return skipped.has(id);
    },
    /** Store a Draft. Returns false, and keeps the old one, when it cannot be stored or the Lock has passed. */
    set(id, d) {
      if (closed()) {
        drop();
        return false;
      }
      const ok = validDraft(d);
      if (!ok) return false;
      drafts.set(id, ok);
      skipped.delete(id);
      save();
      return true;
    },
    /** Skip counts as Naive. A Draft on the Question goes. */
    skip(id) {
      if (closed()) {
        drop();
        return false;
      }
      drafts.delete(id);
      skipped.add(id);
      save();
      return true;
    },
    clear(id) {
      if (drafts.delete(id) || skipped.delete(id)) save();
    },
    /** Ids with a Draft. */
    ids() {
      if (closed()) drop();
      return [...drafts.keys()];
    },
    expire() {
      if (closed()) drop();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
