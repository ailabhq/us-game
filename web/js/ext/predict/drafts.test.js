import { test } from "node:test";
import assert from "node:assert/strict";
import { createDrafts, normalize, openRange, validDraft, withField, withHigh, withLow, withMedian } from "./drafts.js";

function memoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    keys: () => [...map.keys()],
  };
}

const LOCK = Date.parse("2026-11-30T05:00:00.000Z");
const before = () => LOCK - 3600_000;
const book = (storage, turn, lockAt, now) => createDrafts({ storage, turn, lockAt, now });

test("dropped after lock_at", () => {
  const storage = memoryStorage();
  let t = before();
  const first = book(storage, "2026-W49", LOCK, () => t);
  assert.equal(first.set("EIA-CA/2026-11-30", { median: 5.2, low: 5.1, high: 5.3 }), true);
  assert.deepEqual(book(storage, "2026-W49", LOCK, () => t).get("EIA-CA/2026-11-30"), { median: 5.2, low: 5.1, high: 5.3 });

  t = LOCK;
  assert.equal(first.get("EIA-CA/2026-11-30"), null, "the open page loses it at the Lock");
  assert.equal(first.set("EIA-CA/2026-11-30", { median: 5.2 }), false, "and takes no new Draft");
  assert.deepEqual(storage.keys(), [], "the key is gone");
  assert.equal(book(storage, "2026-W49", LOCK, () => t).get("EIA-CA/2026-11-30"), null, "a reload finds nothing");
});

test("dropped after lock_at: another Turn's expired Drafts go too", () => {
  const storage = memoryStorage();
  const old = book(storage, "2026-W48", LOCK - 7 * 86400_000, () => LOCK - 8 * 86400_000);
  old.set("EIA-CA/2026-11-23", { median: 5 });
  assert.equal(storage.keys().length, 1);
  book(storage, "2026-W49", LOCK, before);
  assert.deepEqual(storage.keys(), [], "opening W49 sweeps W48's Drafts");
});

test("kept per Turn id", () => {
  const storage = memoryStorage();
  const w49 = book(storage, "2026-W49", LOCK, before);
  const w50 = book(storage, "2026-W50", LOCK + 7 * 86400_000, before);
  w49.set("EIA-CA/2026-11-30", { median: 5.2 });
  w50.set("EIA-CA/2026-12-07", { median: 4.9, low: 4.8, high: 5 });
  assert.deepEqual(w49.ids(), ["EIA-CA/2026-11-30"]);
  assert.deepEqual(w50.ids(), ["EIA-CA/2026-12-07"]);
  assert.deepEqual(storage.keys().sort(), ["predict:drafts:2026-W49", "predict:drafts:2026-W50"]);
  assert.deepEqual(book(storage, "2026-W49", LOCK, before).get("EIA-CA/2026-11-30"), { median: 5.2, low: null, high: null });
  assert.equal(book(storage, "2026-W49", LOCK, before).get("EIA-CA/2026-12-07"), null);
  w49.clear("EIA-CA/2026-11-30");
  assert.deepEqual(w50.ids(), ["EIA-CA/2026-12-07"], "clearing one Turn leaves the other");
});

test("low above median never stored", () => {
  const storage = memoryStorage();
  const drafts = book(storage, "2026-W49", LOCK, before);
  drafts.set("q", { median: 5, low: 4.8, high: 5.2 });
  assert.equal(drafts.set("q", { median: 5, low: 5.1, high: 5.2 }), false);
  assert.equal(drafts.set("q", { median: 5, low: 4.8, high: 4.9 }), false, "nor a high below the median");
  assert.equal(drafts.set("q", { median: Number.NaN }), false);
  assert.equal(drafts.set("q", { low: 1, high: 2 }), false, "a Draft needs a median");
  assert.deepEqual(drafts.get("q"), { median: 5, low: 4.8, high: 5.2 }, "the earlier Draft stands");
  assert.deepEqual(JSON.parse(storage.getItem("predict:drafts:2026-W49")).drafts.q, { median: 5, low: 4.8, high: 5.2 });

  assert.equal(withField({ median: 5, low: 4.8, high: 5.2 }, "low", 5.1), null, "typed, a low above the median is refused");
  assert.equal(withField({ median: 5, low: 4.8, high: 5.2 }, "high", 4.9), null);
  assert.deepEqual(withField({ median: 5, low: 4.8, high: 5.2 }, "low", 4.5), { median: 5, low: 4.5, high: 5.2 });
  assert.equal(withField(null, "low", 4), null, "no median, no low");
  assert.equal(validDraft({ median: 5, low: 5, high: 5 })?.median, 5, "equal is fine");
});

test("a Draft bad in storage is not read back", () => {
  const storage = memoryStorage();
  storage.setItem("predict:drafts:2026-W49", JSON.stringify({ v: 1, lockAt: LOCK, drafts: { a: { median: 5, low: 6, high: 7 }, b: { median: 1 } }, skipped: ["c", "b"] }));
  const drafts = book(storage, "2026-W49", LOCK, before);
  assert.deepEqual(drafts.ids(), ["b"]);
  assert.equal(drafts.isSkipped("c"), true);
  assert.equal(drafts.isSkipped("b"), false, "a Question with a Draft is not skipped");
  storage.setItem("predict:drafts:2026-W50", "not json");
  assert.doesNotThrow(() => book(storage, "2026-W50", LOCK + 7 * 86400_000, before));
});

test("skip and Draft exclude each other and survive a reload", () => {
  const storage = memoryStorage();
  const drafts = book(storage, "2026-W49", LOCK, before);
  drafts.set("a", { median: 1 });
  drafts.skip("a");
  assert.equal(drafts.get("a"), null);
  assert.equal(drafts.isSkipped("a"), true);
  drafts.set("a", { median: 2 });
  assert.equal(drafts.isSkipped("a"), false);
  drafts.skip("b");
  const again = book(storage, "2026-W49", LOCK, before);
  assert.deepEqual(again.ids(), ["a"]);
  assert.equal(again.isSkipped("b"), true);
});

test("subscribers hear every change", () => {
  const drafts = book(memoryStorage(), "2026-W49", LOCK, before);
  let n = 0;
  const off = drafts.subscribe(() => n++);
  drafts.set("a", { median: 1 });
  drafts.skip("b");
  drafts.clear("a");
  off();
  drafts.set("c", { median: 3 });
  assert.equal(n, 3);
});

test("a range opens the same distance on both sides, and the median pulls the ends along", () => {
  assert.deepEqual(openRange(5.2, 5.37, 3), { median: 5.2, low: 5.03, high: 5.37 });
  assert.deepEqual(openRange(5.2, 5.03, 3), { median: 5.2, low: 5.03, high: 5.37 });
  const d = { median: 5, low: 4.8, high: 5.2 };
  assert.deepEqual(withMedian(d, 4.5), { median: 4.5, low: 4.5, high: 5.2 });
  assert.deepEqual(withMedian(null, 3), { median: 3, low: null, high: null });
  assert.deepEqual(withLow(d, 6), { median: 5, low: 5, high: 5.2 }, "a dragged low stops at the median");
  assert.deepEqual(withHigh(d, 4), { median: 5, low: 4.8, high: 5 });
  assert.equal(withLow(null, 1), null);
  assert.deepEqual(normalize({ median: 5, low: null, high: null }), { median: 5, low: null, high: null });
});

test("a stored blob with a malformed part is read like any corrupt blob: the bad part goes, the rest stays", () => {
  const good = { median: 3.7, low: 3.6, high: 3.9 };
  const blob = (extra) => JSON.stringify({ v: 1, lockAt: LOCK, drafts: { a: good }, ...extra });
  for (const skipped of ["x", 5, {}, true, null]) {
    const storage = memoryStorage();
    storage.setItem("predict:drafts:2026-W49", blob({ skipped }));
    const drafts = book(storage, "2026-W49", LOCK, before);
    assert.deepEqual(drafts.get("a"), good, `Drafts survive skipped=${JSON.stringify(skipped)}`);
    assert.equal(drafts.isSkipped("x"), false);
    assert.equal(drafts.skip("b"), true, "and the book keeps working");
  }
  for (const held of ["abc", 5, [good], null]) {
    const storage = memoryStorage();
    storage.setItem("predict:drafts:2026-W49", JSON.stringify({ v: 1, lockAt: LOCK, drafts: held, skipped: ["b"] }));
    const drafts = book(storage, "2026-W49", LOCK, before);
    assert.deepEqual(drafts.ids(), [], `no Drafts from drafts=${JSON.stringify(held)}`);
    assert.equal(drafts.isSkipped("b"), true, "the well-formed skipped list is kept");
  }
});
