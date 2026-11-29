import { test } from "node:test";
import assert from "node:assert/strict";
import { BuildMissing, createOptionalFiles, loadRequired, RETRY_MS } from "./coreFiles.js";

const ok = (value) => ({ status: "ok", value });
const missing = { status: "missing" };
const failed = (error) => ({ status: "failed", error });

/** `load(name)` answering from `script[name]`, one entry per ask (the last repeats). Counts asks per name. */
function scripted(script) {
  const asked = {};
  const load = async (name) => {
    asked[name] = (asked[name] ?? 0) + 1;
    const row = script[name];
    return row[Math.min(asked[name], row.length) - 1];
  };
  return { load, asked };
}

/** A timer the test fires by hand. */
function manualTimers() {
  const pending = new Map();
  let next = 1;
  return {
    setTimer: (fn, ms) => (pending.set(next, { fn, ms }), next++),
    clearTimer: (id) => pending.delete(id),
    pending,
    async fire() {
      const [id, { fn }] = [...pending][0];
      pending.delete(id);
      fn();
      await new Promise((r) => setImmediate(r));
    },
  };
}

test("required files: values come back in the order asked", async () => {
  const { load } = scripted({ world: [ok(1)], cities: [ok(2)] });
  assert.deepEqual(await loadRequired(load, ["world", "cities"], () => assert.fail("no wait")), [1, 2]);
});

test("a required file that is missing is a missing build, even when another request failed", async () => {
  const { load } = scripted({ world: [missing], cities: [failed("http_503")] });
  await assert.rejects(loadRequired(load, ["world", "cities"], () => assert.fail("no wait")), (err) => {
    assert.ok(err instanceof BuildMissing);
    assert.deepEqual(err.names, ["world"]);
    return true;
  });
});

test("a required file that failed is asked again after the pause, and only that file", async () => {
  const { load, asked } = scripted({ world: [ok(1)], cities: [failed("network"), failed("http_503"), ok(2)] });
  const pauses = [];
  const values = await loadRequired(load, ["world", "cities"], (failures, attempt) => {
    pauses.push([failures, attempt]);
  });
  assert.deepEqual(values, [1, 2]);
  assert.deepEqual(pauses, [
    [[{ name: "cities", error: "network" }], 0],
    [[{ name: "cities", error: "http_503" }], 1],
  ]);
  assert.equal(asked.cities, 3);
});

test("optional files: missing is silent and failed is reported, and neither stops start()", async () => {
  const { load } = scripted({ lenses: [ok({ n: 1 })], sources: [missing], resources: [failed("http_503")] });
  const timers = manualTimers();
  const events = [];
  const files = createOptionalFiles({ load, onFailed: (...a) => events.push(["failed", ...a]), onLoaded: (...a) => events.push(["loaded", ...a]), ...timers });
  assert.deepEqual(await files.start(["lenses", "sources", "resources"]), { lenses: { n: 1 }, sources: null, resources: null });
  assert.deepEqual(events, [["failed", "resources", "http_503", 1]]);
  assert.equal(files.failed("resources"), true);
  assert.equal(files.failed("sources"), false);
});

test("a failed optional file is asked again on the back-off and handed over when it answers", async () => {
  const { load, asked } = scripted({ states: [failed("http_503"), failed("timeout"), ok([{ name: "Texas" }])] });
  const timers = manualTimers();
  const events = [];
  const files = createOptionalFiles({ load, onFailed: (...a) => events.push(["failed", ...a]), onLoaded: (...a) => events.push(["loaded", ...a]), ...timers });
  await files.start(["states"]);
  assert.equal([...timers.pending.values()][0].ms, RETRY_MS[0]);
  await timers.fire();
  assert.equal([...timers.pending.values()][0].ms, RETRY_MS[1]);
  await timers.fire();
  assert.equal(timers.pending.size, 0, "an answer ends the retries");
  assert.deepEqual(events, [
    ["failed", "states", "http_503", 1],
    ["failed", "states", "timeout", 2],
    ["loaded", "states", [{ name: "Texas" }]],
  ]);
  assert.equal(files.failed("states"), false);
  assert.equal(asked.states, 3);
});

test("the back-off stops growing at its last step", async () => {
  const { load } = scripted({ lenses: [failed("network")] });
  const timers = manualTimers();
  const files = createOptionalFiles({ load, onFailed() {}, onLoaded() {}, ...timers });
  await files.start(["lenses"]);
  const waits = [[...timers.pending.values()][0].ms];
  for (let i = 0; i < 4; i++) {
    await timers.fire();
    waits.push([...timers.pending.values()][0].ms);
  }
  assert.deepEqual(waits, [5_000, 15_000, 30_000, 30_000, 30_000]);
});

test("a file that turns out to be missing after a failure settles without a notice, as null", async () => {
  const { load } = scripted({ sources: [failed("http_503"), missing] });
  const timers = manualTimers();
  const events = [];
  const files = createOptionalFiles({ load, onFailed: (...a) => events.push(["failed", ...a]), onLoaded: (...a) => events.push(["loaded", ...a]), ...timers });
  await files.start(["sources"]);
  await timers.fire();
  assert.deepEqual(events, [["failed", "sources", "http_503", 1], ["loaded", "sources", null]]);
  assert.equal(files.failed("sources"), false);
});

test("retry() asks at once, replaces the timer, and keeps one request in flight", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  let asks = 0;
  const load = async () => {
    asks++;
    if (asks === 1) return failed("http_503");
    await gate;
    return ok("back");
  };
  const timers = manualTimers();
  const loaded = [];
  const files = createOptionalFiles({ load, onFailed() {}, onLoaded: (...a) => loaded.push(a), ...timers });
  await files.start(["lenses"]);
  files.retry("lenses");
  files.retry("lenses");
  assert.equal(asks, 2, "the second retry joins the one in flight");
  assert.equal(timers.pending.size, 0, "the back-off timer was replaced by the ask");
  release();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(loaded, [["lenses", "back"]]);
});

test("retry() on a file that is not failing does nothing", async () => {
  const { load, asked } = scripted({ lenses: [ok(1)] });
  const files = createOptionalFiles({ load, onFailed() {}, onLoaded: () => assert.fail("no hand-over"), ...manualTimers() });
  await files.start(["lenses"]);
  files.retry("lenses");
  assert.equal(asked.lenses, 1);
});

test("stop() cancels the back-off and drops an answer that was already on its way", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  let asks = 0;
  const load = async () => (++asks === 1 ? failed("network") : (await gate, ok("late")));
  const timers = manualTimers();
  const files = createOptionalFiles({ load, onFailed() {}, onLoaded: () => assert.fail("a stopped page takes nothing"), ...timers });
  await files.start(["lenses"]);
  files.retry("lenses");
  files.stop();
  release();
  await new Promise((r) => setImmediate(r));
  assert.equal(timers.pending.size, 0);
  assert.equal(files.failed("lenses"), false);
});
