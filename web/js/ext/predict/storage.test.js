import { test } from "node:test";
import assert from "node:assert/strict";
import { deviceStorage, forget, keysOf, memoryStorage, readJson, writeJson } from "../../storage.js";
import { createCoach } from "./coach.js";
import { createDrafts } from "./drafts.js";
import { createRemind } from "./remind.js";
import { createResults } from "./scenarios.js";
import { LOCK, NOW, recordingStorage, refusingStorage, swapGlobals } from "./testkit.js";

const set = swapGlobals(["localStorage"]);
const refuseOnTouch = () => Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  get() {
    throw new DOMException("denied", "SecurityError");
  },
});

test("a value written reads back as it was, and a key that is not there reads null", () => {
  const storage = memoryStorage();
  assert.equal(readJson(storage, "k"), null);
  assert.equal(writeJson(storage, "k", { v: 1, list: [1, "a", null] }), true);
  assert.deepEqual(readJson(storage, "k"), { v: 1, list: [1, "a", null] });
  assert.equal(writeJson(storage, "n", 0), true);
  assert.equal(readJson(storage, "n"), 0, "a stored zero is a zero, not nothing");
  assert.equal(forget(storage, "k"), true);
  assert.equal(readJson(storage, "k"), null);
});

test("text that is not JSON reads as nothing, never as a throw", () => {
  const storage = memoryStorage();
  for (const junk of ["{", "not json", "", "undefined"]) {
    storage.setItem("k", junk);
    assert.equal(readJson(storage, "k"), null, JSON.stringify(junk));
  }
});

test("a storage that refuses is answered with null, false and no keys, and nothing throws", () => {
  const storage = refusingStorage();
  assert.equal(readJson(storage, "k"), null);
  assert.equal(writeJson(storage, "k", 1), false, "the caller learns that nothing was kept");
  assert.equal(forget(storage, "k"), false);
  assert.deepEqual(keysOf(storage), []);
});

test("a full disk refuses the write and leaves what was already there", () => {
  const storage = memoryStorage();
  writeJson(storage, "k", { old: true });
  const full = { ...storage, setItem: () => { throw new DOMException("quota", "QuotaExceededError"); } };
  assert.equal(writeJson(full, "k", { old: false }), false);
  assert.deepEqual(readJson(storage, "k"), { old: true });
});

test("the keys come back as a list that stays put while the caller removes them", () => {
  const storage = memoryStorage();
  for (const k of ["a", "b", "c"]) writeJson(storage, k, k);
  for (const k of keysOf(storage)) forget(storage, k);
  assert.deepEqual(keysOf(storage), []);
});

test("a browser that refuses localStorage, on the first touch or on use, gets a store that works for the page", () => {
  for (const arrange of [refuseOnTouch, () => set("localStorage", refusingStorage())]) {
    arrange();
    const storage = deviceStorage();
    assert.equal(writeJson(storage, "k", 5), true);
    assert.equal(readJson(storage, "k"), 5);
  }
});

test("a browser that allows localStorage gets localStorage itself", () => {
  const local = recordingStorage();
  set("localStorage", local);
  assert.equal(deviceStorage(), local);
});

test("a page whose storage refuses still keeps its Drafts, its help, its offer and its record for the page", () => {
  const storage = refusingStorage();
  const drafts = createDrafts({ storage, turn: "2026-W49", lockAt: LOCK, now: () => NOW });
  let heard = 0;
  drafts.subscribe(() => heard++);
  assert.equal(drafts.set("EIA-CA/2026-11-30", { median: 5.2 }), true);
  assert.deepEqual(drafts.get("EIA-CA/2026-11-30"), { median: 5.2, low: null, high: null });
  assert.equal(drafts.skip("EIA-FL/2026-11-30"), true);
  assert.equal(heard, 2, "the sheet is told of each change even though nothing was stored");

  const coach = createCoach({ storage });
  assert.equal(coach.stripVisible(), true);
  coach.noteDraft();
  assert.equal(coach.stripVisible(), false, "the strip is done for this page");

  const results = createResults({ storage });
  assert.deepEqual(results.record("warmup-2019", 7), { best: 7, latest: 7 }, "the result shows once");
  assert.equal(results.get("warmup-2019"), null, "and is not kept");

  const remind = createRemind({ storage });
  remind.earn();
  assert.equal(remind.show(), true);
});
