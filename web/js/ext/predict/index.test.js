import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { install } from "./index.js";

const realLocation = globalThis.location;
afterEach(() => { globalThis.location = realLocation; });

function fakeApp() {
  const calls = { hash: {}, on: {} };
  const app = {
    hash: { register: (key, h) => { calls.hash[key] = h; } },
    on: (name, fn) => { calls.on[name] = fn; },
  };
  return { app, calls };
}

test("index.js imports nothing, so the loader's wait for install covers no more than the app's own extensions", () => {
  const source = readFileSync(new URL("./index.js", import.meta.url), "utf8");
  assert.deepEqual(source.match(/^\s*import\s[^(]/gm), null, "a static import would join the boot path");
  assert.ok(source.includes('import("./turn.js")'), "the Turn loads on demand, after the extensions event");
});

test("install registers its hooks and waits for the extensions event to load the Turn", () => {
  globalThis.location = { hash: "" };
  const { app, calls } = fakeApp();
  install(app);
  assert.deepEqual(Object.keys(calls.hash), ["turn", "scenario"]);
  assert.deepEqual(Object.keys(calls.on).sort(), ["extensions", "mapclick", "mode"]);
  assert.equal(calls.on.mapclick({}), false, "no Turn yet: the click is left to the City view");
  assert.equal(calls.on.mode(), undefined);
});

test("a link's turn= survives in the hash until the Turn has loaded", () => {
  globalThis.location = { hash: "#turn=3" };
  const { app, calls } = fakeApp();
  install(app);
  assert.equal(calls.hash.turn.get(), "3", "a hash write before the Turn loads keeps the key");
  calls.hash.turn.set("review");
  assert.equal(calls.hash.turn.get(), "review", "and follows a link followed meanwhile");
  calls.hash.turn.set(null);
  assert.equal(calls.hash.turn.get(), null);
});

test("a link's scenario= is registered with core's hash state and survives until the Turn module has loaded", () => {
  globalThis.location = { hash: "#scenario=warmup-2019" };
  const { app, calls } = fakeApp();
  install(app);
  assert.equal(calls.hash.scenario.get(), "warmup-2019", "core keeps only registered keys, so a write before the load keeps this one");
  assert.equal(calls.hash.turn.get(), null, "a Scenario link is not a Turn link");
  calls.hash.scenario.set("gas-spike-2022");
  assert.equal(calls.hash.scenario.get(), "gas-spike-2022");
  calls.hash.scenario.set(null);
  assert.equal(calls.hash.scenario.get(), null);
});
