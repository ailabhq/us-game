import { test } from "node:test";
import assert from "node:assert/strict";
import { AFTER_PRINT, BEFORE_PRINT, WEEK_LOCK, WEEK_PLAYER as P, weekFiles } from "./testkit.js";
import { createRelease, POLL_MS } from "./release.js";

const OPEN_LOCK = WEEK_LOCK + 7 * 86_400_000;

/** A clock, timers that fire only when the test advances it, a data source that answers what `files` holds, and the consumers. */
function rig({ files = weekFiles(), me = P.ada, start = BEFORE_PRINT, openLock = OPEN_LOCK, openTurn = "2026-W51" } = {}) {
  const state = { t: start, files, loads: [], refreshes: 0 };
  const timers = new Map();
  let nextId = 1;
  const data = {
    async load(id) {
      state.loads.push(id);
      await state.gate;
      return state.files;
    },
    async refresh(held) {
      state.refreshes++;
      return state.files ?? held;
    },
  };
  const calls = { sheet: [], chip: [], sink: [] };
  const sheet = { session: { player: me ? { id: me } : null }, setWeek: (week, opts) => calls.sheet.push({ week, opts }) };
  const chip = { setWeek: (w) => calls.chip.push(w) };
  const sink = { set: (week, fresh) => calls.sink.push({ week, fresh }) };
  const places = [];
  const release = createRelease({
    app: { w: { raw: { states: [{ abbr: "OH", name: "Ohio" }] } } }, chip, sinks: [sink], data, now: () => state.t,
    timers: { set: (fn, ms) => (timers.set(nextId, { fn, at: state.t + ms }), nextId++), clear: (id) => timers.delete(id) },
    makePlace: (_app, questions) => (places.push(questions.map((q) => q.id)), { questionAt: (ev) => ({ id: `hit:${ev}` }) }),
  });
  const t = { model: { turn: openTurn, lockAt: openLock }, sheet };
  const fire = async () => {
    const [id, due] = [...timers.entries()][0] ?? [];
    assert.ok(due, "a poll is waiting");
    timers.delete(id);
    state.t = Math.max(state.t, due.at);
    await due.fn();
  };
  return { release, state, calls, timers, t, fire, places, sheet };
}

test("the week of an open Turn is the Turn before it, read once and handed to the sheet, the chip and each sink", async () => {
  const r = rig();
  await r.release.follow(r.t, "2026-W50");
  assert.deepEqual(r.state.loads, ["2026-W50"]);
  assert.equal(r.calls.sheet.at(-1).week.turn, "2026-W50");
  assert.deepEqual(r.calls.chip.at(-1), { points: 0 }, "a Player with Forecasts in the Turn has Points of 0 before any Print lands");
  assert.deepEqual(r.calls.sink.at(-1).fresh, [], "what was there when the page opened is not new");
  assert.equal(r.places.length, 1);
  assert.deepEqual(r.places[0], ["EIA-BOSTON/2026-12-07", "EIA-OH/2026-12-07", "DOL-AR/2026-12-05"]);
});

test("a Print that lands while the page is open is fresh, reaches the chip, and only once", async () => {
  const r = rig();
  await r.release.follow(r.t, "2026-W50");
  assert.equal(r.timers.size, 1, "Questions are waiting, so a poll is set");
  r.state.t = AFTER_PRINT;
  await r.fire();
  assert.deepEqual(r.calls.sink.at(-1).fresh.sort(), ["EIA-BOSTON/2026-12-07", "EIA-OH/2026-12-07"]);
  assert.deepEqual(r.calls.chip.at(-1), { points: 25.5 });
  assert.equal(r.state.refreshes, 1);
  const drawn = { sheet: r.calls.sheet.length, chip: r.calls.chip.length, sink: r.calls.sink.length };
  await r.fire();
  assert.deepEqual({ sheet: r.calls.sheet.length, chip: r.calls.chip.length, sink: r.calls.sink.length }, drawn, "a poll that read the same files draws nothing again");
  assert.equal(r.places.length, 1, "the same Turn keeps its place");
});

test("a poll that reads a corrected file draws again, and so does a clock that passes a Release the files already held", async () => {
  const held = weekFiles();
  const r = rig({ files: held, start: BEFORE_PRINT });
  await r.release.follow(r.t, "2026-W50");
  const first = r.calls.sheet.length;
  r.state.t = AFTER_PRINT;
  await r.fire();
  assert.equal(r.calls.sheet.length, first + 1, "the same files, but the Release has passed: the Prints land");
  assert.deepEqual(r.calls.sink.at(-1).fresh.sort(), ["EIA-BOSTON/2026-12-07", "EIA-OH/2026-12-07"]);
  const corrected = { ...held, scores: structuredClone(held.scores) };
  corrected.scores.questions[0].print += 0.01;
  r.state.files = corrected;
  await r.fire();
  assert.equal(r.calls.sheet.length, first + 2, "an erratum changes a file, so the sheet draws it");
  assert.deepEqual(r.calls.sink.at(-1).fresh, [], "a corrected Print is not a new landing");
});

test("a spectator's chip gets no week, and a Player who signs in mid-week gets one", async () => {
  const r = rig({ me: null, start: AFTER_PRINT });
  await r.release.follow(r.t, "2026-W50");
  assert.equal(r.calls.chip.at(-1), null);
  assert.equal(r.calls.sheet.at(-1).week.summary.spectator, true);
  r.sheet.session = { player: { id: P.ada } };
  r.release.refreshSession();
  assert.deepEqual(r.calls.chip.at(-1), { points: 25.5 });
  assert.deepEqual(r.calls.sink.at(-1).fresh, [], "a different viewer is not a new Print");
  r.sheet.session = { player: { id: P.cy } };
  r.release.refreshSession();
  assert.equal(r.calls.chip.at(-1), null, "a Player with no Forecast in the Turn is a spectator");
});

test("polling stops once every Question has landed or gone Void, and not before", async () => {
  const late = Date.parse("2026-12-12T00:00:00.000Z");
  const settledAr = { status: "settled", print: 2100, naive: { value: 2000, score: 100, points: 0 }, spread: { low: 1800, median: 2000, high: 2300, score: 90, points: 3 } };
  const landed = weekFiles();
  landed.scores.questions[2] = { ...landed.scores.questions[2], ...settledAr };
  const a = rig({ files: landed, start: late });
  await a.release.follow(a.t, "2026-W50");
  assert.equal(a.timers.size, 0, "every Print is in and the clock is past every Release");

  const voided = weekFiles();
  voided.scores.questions[2] = { ...voided.scores.questions[2], status: "void", void: "cancelled" };
  const b = rig({ files: voided, start: late });
  await b.release.follow(b.t, "2026-W50");
  assert.equal(b.timers.size, 0, "a Void Question waits for nothing");

  const early = rig({ files: landed, start: BEFORE_PRINT });
  await early.release.follow(early.t, "2026-W50");
  assert.equal(early.timers.size, 1, "the files hold the Prints but the clock has not reached the Release, so it keeps looking");
});

test("the poll belongs to the page, not the sheet: a closed sheet changes nothing, and a new Turn or stop() ends it", async () => {
  const r = rig();
  await r.release.follow(r.t, "2026-W50");
  assert.equal(r.timers.size, 1);
  r.sheet.isOpen = false;
  r.state.t = AFTER_PRINT;
  await r.fire();
  assert.equal(r.timers.size, 1, "the chip and the pills still wait for the next Print with the sheet closed");
  assert.equal(r.calls.chip.at(-1).points, 25.5);
  const next = { ...r.t, model: { turn: "2026-W52", lockAt: OPEN_LOCK + 7 * 86_400_000 } };
  r.state.files = null;
  await r.release.follow(next, null);
  assert.equal(r.timers.size, 0, "following a Turn with no week drops the old poll");
  await r.release.follow(r.t, "2026-W50");
  assert.equal(r.timers.size, 1);
  r.release.stop();
  assert.equal(r.timers.size, 0);
  assert.equal(r.release.week, null);
});

test("a poll that was already in flight when the release stopped sets no timer and draws nothing", async () => {
  const r = rig();
  await r.release.follow(r.t, "2026-W50");
  const [id, due] = [...r.timers.entries()][0];
  r.timers.delete(id);
  const drawn = { sheet: r.calls.sheet.length, chip: r.calls.chip.length, sink: r.calls.sink.length };
  r.state.t = AFTER_PRINT;
  const pending = due.fn();
  r.release.stop();
  await pending;
  assert.equal(r.timers.size, 0, "a stopped release never sets another timer");
  assert.deepEqual({ sheet: r.calls.sheet.length, chip: r.calls.chip.length, sink: r.calls.sink.length }, drawn);
});

test("a Turn with no files yet reads as no week and is asked again every minute", async () => {
  const r = rig({ files: null });
  await r.release.follow(r.t, "2026-W50");
  assert.equal(r.calls.sheet.at(-1).week, null);
  assert.equal(r.timers.size, 1);
  assert.equal(r.state.refreshes, 0);
  r.state.files = weekFiles();
  await r.fire();
  assert.equal(r.state.loads.length, 2, "no files held, so it loads and does not refresh");
  assert.equal(r.calls.sheet.at(-1).week.turn, "2026-W50");
  assert.equal(r.state.t - BEFORE_PRINT, POLL_MS);
});

test("a Turn whose files have not appeared is asked again after exactly sixty seconds, and the period is pinned", async () => {
  assert.equal(POLL_MS, 60_000);
  const r = rig({ files: null });
  await r.release.follow(r.t, "2026-W50");
  const [due] = [...r.timers.values()];
  assert.equal(due.at - BEFORE_PRINT, 60_000, "the first poll is one minute out");
  await r.fire();
  const [next] = [...r.timers.values()];
  assert.equal(next.at - r.state.t, 60_000, "and each one a minute after the last");
});

test("Prints that had landed when the page opened are not fresh: the map pops nothing for them", async () => {
  const r = rig({ start: AFTER_PRINT });
  await r.release.follow(r.t, "2026-W50");
  assert.deepEqual(r.calls.sheet.at(-1).week.questions.filter((c) => c.status === "landed").length, 2, "two Prints are in");
  assert.deepEqual(r.calls.sink.at(-1).fresh, [], "and neither is new to the page");
});

test("a week whose files resolve after the release was stopped, or after a newer Turn was followed, is not applied", async () => {
  const stopped = rig();
  let open;
  stopped.state.gate = new Promise((r) => (open = r));
  const pending = stopped.release.follow(stopped.t, "2026-W50");
  const drawn = () => ({ sheet: stopped.calls.sheet.length, chip: stopped.calls.chip.length, sink: stopped.calls.sink.length });
  const before = drawn();
  stopped.release.stop();
  open();
  await pending;
  assert.deepEqual(drawn(), before, "nothing reaches the sheet, the chip or a sink after stop()");
  assert.equal(stopped.timers.size, 0, "and no poll is set");

  const r = rig();
  let first;
  r.state.gate = new Promise((res) => (first = res));
  const a = r.release.follow(r.t, "2026-W50");
  r.state.gate = null;
  r.state.files = weekFiles({ league: { ...weekFiles().league, through: "newer" } });
  await r.release.follow({ ...r.t, model: { turn: "2026-W51", lockAt: OPEN_LOCK } }, "2026-W50");
  const seen = r.calls.sheet.length;
  first();
  await a;
  assert.equal(r.calls.sheet.length, seen, "the older follow's files are dropped");
});

test("a Turn with a different week of its own: once the open Turn has locked, its own week is the one on show", async () => {
  const r = rig({ openTurn: "2026-W51", openLock: BEFORE_PRINT + 60_000 });
  await r.release.follow(r.t, "2026-W50");
  assert.deepEqual(r.state.loads, ["2026-W50"]);
  r.state.t = BEFORE_PRINT + 61_000;
  r.state.files = null;
  await r.release.retarget();
  assert.deepEqual(r.state.loads, ["2026-W50", "2026-W51"], "the Turn that just locked is now the week");
  assert.equal(r.calls.sheet.at(-1).week, null, "its files are not out yet");
  assert.equal(r.calls.chip.at(-1), null);
  await r.release.retarget();
  assert.equal(r.state.loads.length, 2, "asking again for the same Turn reads nothing");
});

test("the first Turn has no previous Turn, so there is no week at all", async () => {
  const r = rig();
  await r.release.follow(r.t, null);
  assert.deepEqual(r.state.loads, []);
  assert.equal(r.calls.sheet.length, 0, "there is nothing to say about a week that is not there");
  assert.equal(r.timers.size, 0);
});

test("a view that throws does not stop the others, and a file that does not read is no week", async () => {
  const r = rig({ start: AFTER_PRINT });
  const order = [];
  const rel = createRelease({
    app: {}, chip: { setWeek() {} }, data: { load: async () => r.state.files, refresh: async (f) => f }, now: () => r.state.t,
    sinks: [{ set: () => { throw new Error("boom"); } }, { set: (w) => order.push(w?.turn) }],
    timers: { set: () => 1, clear() {} }, makePlace: () => ({}),
  });
  const warn = console.warn;
  console.warn = () => {};
  try {
    await rel.follow(r.t, "2026-W50");
    assert.deepEqual(order, [undefined, "2026-W50"], "the week is cleared, then set, and the failing sink did not stop the next");
    const broken = rig({ start: AFTER_PRINT, files: { packet: { turn: "bad" }, dump: {}, scores: { questions: [] } } });
    await broken.release.follow(broken.t, "2026-W50");
    assert.equal(broken.calls.sheet.at(-1).week, null);
  } finally {
    console.warn = warn;
  }
});

test("a click on the map asks the week's own places, and a Governor's state is named from the map", async () => {
  const r = rig();
  assert.equal(r.release.questionAt("x"), null, "nothing followed yet");
  await r.release.follow(r.t, "2026-W50");
  assert.deepEqual(r.release.questionAt("x"), { id: "hit:x" });
  assert.equal(r.calls.sheet.at(-1).opts.stateName("OH"), "Ohio");
  assert.equal(r.calls.sheet.at(-1).opts.stateName("ZZ"), "ZZ");
});
