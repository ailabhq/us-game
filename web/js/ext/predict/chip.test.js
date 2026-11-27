import { test } from "node:test";
import assert from "node:assert/strict";
import { chipShort, chipText, countdown, createChip, nextTick } from "./chip.js";

const LOCK = Date.parse("2026-11-30T05:00:00.000Z");
const D = 86_400_000;
const H = 3_600_000;
const M = 60_000;

test("the countdown text", () => {
  assert.equal(countdown(2 * D + 4 * H + 59 * M), "2d 4h");
  assert.equal(countdown(1 * D), "1d 0h");
  assert.equal(countdown(4 * H + 12 * M + 40_000), "4h 12m");
  assert.equal(countdown(12 * M + 30_000), "12m 30s");
  assert.equal(countdown(59_999), "59s");
  assert.equal(countdown(0), "0s");
  assert.equal(countdown(-5_000), "0s", "never negative");
});

test("before the Lock the chip reads Turn, countdown and Drafts out of the Questions", () => {
  const base = { turn: "2026-W49", lockAt: LOCK, total: 10 };
  assert.equal(chipText({ ...base, now: LOCK - (2 * D + 4 * H), count: 7 }), "Turn 2026-W49 · locks in 2d 4h · 7/10");
  assert.equal(chipText({ ...base, now: LOCK - 90 * M, count: 0 }), "Turn 2026-W49 · locks in 1h 30m · 0/10");
  assert.equal(chipText({ ...base, now: LOCK - 5 * M, count: 10 }), "Turn 2026-W49 · locks in 5m 0s · 10/10");
});

test("at the Lock the chip says locked and stops counting", () => {
  const base = { turn: "2026-W49", lockAt: LOCK, total: 10, count: 7 };
  assert.equal(chipText({ ...base, now: LOCK }), "Turn 2026-W49 · locked");
  assert.equal(chipText({ ...base, now: LOCK + D }), "Turn 2026-W49 · locked");
});

test("the next tick lands on the change of text", () => {
  assert.equal(nextTick(2 * D + 4 * H + 30 * M), 30 * M + 5, "above a day it follows the hour");
  assert.equal(nextTick(4 * H + 12 * M + 40_000), 40_000 + 5, "above an hour it follows the minute");
  assert.equal(nextTick(30 * M + 400), 400 + 5, "under an hour it follows the second");
  assert.equal(nextTick(30 * M), 1000 + 5, "on a whole second it waits a whole one");
});

function harness(start) {
  let t = start;
  const timers = new Map();
  let nextId = 1;
  const draws = [];
  const chip = createChip({
    render: (text, state, short) => draws.push({ text, state, short }),
    now: () => t,
    timers: {
      set: (fn, ms) => (timers.set(nextId, { fn, at: t + ms }), nextId++),
      clear: (id) => timers.delete(id),
    },
  });
  const advance = (ms) => {
    const end = t + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      t = due[1].at;
      due[1].fn();
    }
    t = end;
  };
  return { chip, draws, advance, timers };
}

test("the chip moves hidden, open, locked and back to open for the next Turn", () => {
  const h = harness(LOCK - 2 * M);
  assert.equal(h.chip.state, "hidden");
  h.chip.set({ turn: "2026-W49", lockAt: LOCK, count: 3, total: 10 });
  assert.equal(h.chip.state, "open");
  assert.equal(h.chip.text, "Turn 2026-W49 · locks in 2m 0s · 3/10");
  h.advance(30_000);
  assert.equal(h.chip.text, "Turn 2026-W49 · locks in 1m 30s · 3/10", "it ticks by itself");
  h.chip.setCount(4);
  assert.equal(h.chip.text, "Turn 2026-W49 · locks in 1m 30s · 4/10", "a new Draft shows at once");
  h.advance(90_000 + 10);
  assert.equal(h.chip.state, "locked");
  assert.equal(h.chip.text, "Turn 2026-W49 · locked");
  assert.equal(h.timers.size, 0, "a locked chip sets no timer");
  const next = LOCK + 7 * D;
  h.chip.set({ turn: "2026-W50", lockAt: next, count: 0, total: 10 });
  assert.equal(h.chip.state, "open");
  assert.equal(h.chip.text, "Turn 2026-W50 · locks in 6d 23h · 0/10");
});

test("an unchanged count paints nothing", () => {
  const h = harness(LOCK - 2 * D);
  h.chip.set({ turn: "2026-W49", lockAt: LOCK, count: 3, total: 10 });
  const n = h.draws.length;
  h.chip.setCount(3);
  assert.equal(h.draws.length, n);
});

test("the short text carries the countdown and the count, and the full text is the chip's accessible name", () => {
  const base = { turn: "2026-W49", lockAt: LOCK, total: 10 };
  assert.equal(chipShort({ ...base, now: LOCK - (2 * D + 4 * H), count: 7 }), "2d 4h · 7/10");
  assert.equal(chipShort({ ...base, now: LOCK - 90 * M, count: 0 }), "1h 30m · 0/10");
  assert.equal(chipShort({ ...base, now: LOCK, count: 7 }), "locked");

  const h = harness(LOCK - 2 * D);
  h.chip.set({ turn: "2026-W49", lockAt: LOCK, count: 3, total: 10 });
  assert.equal(h.chip.short, "2d 0h · 3/10");
  const drew = h.draws.at(-1);
  assert.deepEqual(drew, { text: "Turn 2026-W49 · locks in 2d 0h · 3/10", state: "open", short: "2d 0h · 3/10" });
  assert.ok(drew.text.includes("locks in 2d 0h") && drew.text.endsWith("3/10"), "countdown and count are in the name");
});
