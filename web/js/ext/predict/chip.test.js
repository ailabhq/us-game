import { test } from "node:test";
import assert from "node:assert/strict";
import { chipShort, chipText, countdown, createChip, nextTick, questionCounts } from "./chip.js";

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

test("before the Lock the chip reads Turn, countdown, Drafts and saved Forecasts, counted apart", () => {
  const base = { turn: "2026-W49", lockAt: LOCK };
  assert.equal(chipText({ ...base, now: LOCK - (2 * D + 4 * H), drafts: 3, saved: 0 }), "Turn 2026-W49 · locks in 2d 4h · 3 drafts · 0 saved");
  assert.equal(chipText({ ...base, now: LOCK - 90 * M, drafts: 0, saved: 0 }), "Turn 2026-W49 · locks in 1h 30m · 0 saved");
  assert.equal(chipText({ ...base, now: LOCK - 90 * M, drafts: 1, saved: 0 }), "Turn 2026-W49 · locks in 1h 30m · 1 draft · 0 saved");
  assert.equal(chipText({ ...base, now: LOCK - 90 * M, drafts: 8, saved: 2 }), "Turn 2026-W49 · locks in 1h 30m · 8 drafts · 2 saved");
  assert.equal(chipText({ ...base, now: LOCK - 5 * M, drafts: 0, saved: 10 }), "Turn 2026-W49 · locks in 5m 0s · 10 saved");
});

test("at the Lock the chip says locked and stops counting", () => {
  const base = { turn: "2026-W49", lockAt: LOCK, drafts: 2, saved: 5 };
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
  h.chip.set({ turn: "2026-W49", lockAt: LOCK, drafts: 3, saved: 0 });
  assert.equal(h.chip.state, "open");
  assert.equal(h.chip.text, "Turn 2026-W49 · locks in 2m 0s · 3 drafts · 0 saved");
  h.advance(30_000);
  assert.equal(h.chip.text, "Turn 2026-W49 · locks in 1m 30s · 3 drafts · 0 saved", "it ticks by itself");
  h.chip.setCounts({ drafts: 4, saved: 0 });
  assert.equal(h.chip.text, "Turn 2026-W49 · locks in 1m 30s · 4 drafts · 0 saved", "a new Draft shows at once");
  h.advance(90_000 + 10);
  assert.equal(h.chip.state, "locked");
  assert.equal(h.chip.text, "Turn 2026-W49 · locked");
  assert.equal(h.timers.size, 0, "a locked chip sets no timer");
  const next = LOCK + 7 * D;
  h.chip.set({ turn: "2026-W50", lockAt: next, drafts: 0, saved: 0 });
  assert.equal(h.chip.state, "open");
  assert.equal(h.chip.text, "Turn 2026-W50 · locks in 6d 23h · 0 saved");
});

test("a Draft that becomes saved repaints the chip though the answered total stays the same", () => {
  const h = harness(LOCK - 2 * D);
  h.chip.set({ turn: "2026-W49", lockAt: LOCK, drafts: 3, saved: 0 });
  h.chip.setCounts({ drafts: 2, saved: 1 });
  assert.equal(h.chip.text, "Turn 2026-W49 · locks in 2d 0h · 2 drafts · 1 saved");
  h.chip.setCounts({ drafts: 0, saved: 3 });
  assert.equal(h.chip.text, "Turn 2026-W49 · locks in 2d 0h · 3 saved");
});

test("unchanged counts paint nothing", () => {
  const h = harness(LOCK - 2 * D);
  h.chip.set({ turn: "2026-W49", lockAt: LOCK, drafts: 3, saved: 1 });
  const n = h.draws.length;
  h.chip.setCounts({ drafts: 3, saved: 1 });
  assert.equal(h.draws.length, n);
});

test("the short text is the counts without the countdown, and the full text is the chip's accessible name", () => {
  const base = { turn: "2026-W49", lockAt: LOCK };
  assert.equal(chipShort({ ...base, now: LOCK - (2 * D + 4 * H), drafts: 3, saved: 0 }), "3 drafts · 0 saved");
  assert.equal(chipShort({ ...base, now: LOCK - 90 * M, drafts: 0, saved: 0 }), "0 saved");
  assert.equal(chipShort({ ...base, now: LOCK - 90 * M, drafts: 1, saved: 0 }), "1 draft · 0 saved");
  assert.equal(chipShort({ ...base, now: LOCK - 90 * M, drafts: 8, saved: 2 }), "8 drafts · 2 saved");
  assert.equal(chipShort({ ...base, now: LOCK - 90 * M, drafts: 0, saved: 10 }), "10 saved");
  assert.equal(chipShort({ ...base, now: LOCK, drafts: 3, saved: 1 }), "locked");

  const h = harness(LOCK - 2 * D);
  h.chip.set({ turn: "2026-W49", lockAt: LOCK, drafts: 3, saved: 0 });
  assert.deepEqual(h.draws.at(-1), { text: "Turn 2026-W49 · locks in 2d 0h · 3 drafts · 0 saved", state: "open", short: "3 drafts · 0 saved" });
});

const NEXT_LOCK = LOCK + 7 * D;

test("after the Lock a Player with a Forecast in the locked Turn reads Release week and their Points", () => {
  const h = harness(LOCK + 2 * H);
  h.chip.set({ turn: "2026-W50", lockAt: NEXT_LOCK, drafts: 0, saved: 0, week: { points: 312.4 } });
  assert.equal(h.chip.state, "week");
  assert.equal(h.chip.text, "Release week \u00b7 +312 pts");
  assert.equal(h.chip.short, "Week \u00b7 +312 pts");
  assert.deepEqual(h.draws.at(-1), { text: "Release week \u00b7 +312 pts", state: "week", short: "Week \u00b7 +312 pts" });
  h.chip.setWeek({ points: -24.2 });
  assert.equal(h.chip.text, "Release week \u00b7 \u221224 pts", "a loss reads with a minus");
  h.chip.setWeek({ points: 0 });
  assert.equal(h.chip.text, "Release week \u00b7 0 pts");
  const n = h.draws.length;
  h.chip.setWeek({ points: 0 });
  assert.equal(h.draws.length, n, "the same Points paint nothing");
});

test("after the Lock everyone else sees the open Turn's countdown and counts", () => {
  const h = harness(LOCK + 2 * H);
  h.chip.set({ turn: "2026-W50", lockAt: NEXT_LOCK, drafts: 4, saved: 0, week: null });
  assert.equal(h.chip.state, "open");
  assert.equal(h.chip.text, "Turn 2026-W50 \u00b7 locks in 6d 22h \u00b7 4 drafts \u00b7 0 saved");
  assert.equal(h.chip.short, "4 drafts \u00b7 0 saved");
  h.chip.setCounts({ drafts: 3, saved: 2 });
  assert.equal(h.chip.text, "Turn 2026-W50 \u00b7 locks in 6d 22h \u00b7 3 drafts \u00b7 2 saved");
  h.chip.setWeek(null);
  assert.equal(h.chip.state, "open", "no Forecast in the locked Turn, no change");
});

test("a Turn that has locked with no next Turn yet reads locked, and a Release week outranks it", () => {
  const h = harness(LOCK + 2 * H);
  h.chip.set({ turn: "2026-W49", lockAt: LOCK, drafts: 4, saved: 0 });
  assert.equal(h.chip.state, "locked");
  assert.equal(h.chip.text, "Turn 2026-W49 \u00b7 locked");
  h.chip.setWeek({ points: 88 });
  assert.equal(h.chip.state, "week");
  assert.equal(h.chip.text, "Release week \u00b7 +88 pts");
  assert.equal(h.timers.size, 0, "a locked Turn sets no timer, with or without a week");
});

test("a chip in week state still wakes at the Lock, so the next Turn is looked for", () => {
  const seen = [];
  let t = NEXT_LOCK - 2 * M;
  const timers = new Map();
  let id = 1;
  const chip = createChip({
    render: (text, state, short, locked) => seen.push({ state, locked }),
    now: () => t,
    timers: { set: (fn, ms) => (timers.set(id, { fn, at: t + ms }), id++), clear: (k) => timers.delete(k) },
  });
  chip.set({ turn: "2026-W50", lockAt: NEXT_LOCK, drafts: 0, saved: 0, week: { points: 5 } });
  assert.deepEqual(seen.at(-1), { state: "week", locked: false });
  t = NEXT_LOCK + 10;
  [...timers.values()][0].fn();
  assert.deepEqual(seen.at(-1), { state: "week", locked: true });
});

test("a Draft over a saved Forecast counts as a Draft and the Forecast still counts as saved; ids off the Turn count for neither", () => {
  const model = { questions: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }] };
  const drafts = { ids: () => ["a", "b", "y"] };
  const saved = new Map([["b", {}], ["c", {}], ["z", {}]]);
  assert.deepEqual(questionCounts(model, drafts, saved), { drafts: 2, saved: 2 });
});
