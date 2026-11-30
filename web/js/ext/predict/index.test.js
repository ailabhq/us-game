import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { install } from "./index.js";
import { swapGlobals } from "./testkit.js";

const set = swapGlobals(["location", "history", "__predictBoot"]);

function fakeApp() {
  const calls = { hash: {}, on: {} };
  const app = {
    hash: { register: (key, h) => { calls.hash[key] = h; } },
    on: (name, fn) => { calls.on[name] = fn; },
  };
  return { app, calls };
}

test("install needs no module but index.js, and the Turn module loads only after the extensions event", async () => {
  const dir = mkdtempSync(join(tmpdir(), "predict-boot-"));
  const seen = { loaded: false, app: null };
  set("__predictBoot", seen);
  try {
    writeFileSync(join(dir, "package.json"), '{"type":"module"}');
    copyFileSync(new URL("./index.js", import.meta.url), join(dir, "index.js"));
    writeFileSync(join(dir, "turn.js"), `
      globalThis.__predictBoot.loaded = true;
      export function createTurnRuntime(app) {
        globalThis.__predictBoot.app = app;
        return { run: async () => {} };
      }`);
    const boot = await import(pathToFileURL(join(dir, "index.js")).href);
    set("location", { hash: "", search: "", pathname: "/" });
    let lifted = 0;
    const { app, calls } = fakeApp();
    app.endSplash = () => { lifted++; };
    boot.install(app);
    // A dynamic import settles over several turns of the event loop, not within the synchronous call, so an eager one needs time to show.
    for (let k = 0; k < 20; k++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(seen.loaded, false, "an import of index.js or install() that reached the Turn would join the boot path");
    calls.on.extensions();
    for (let k = 0; k < 200 && !lifted; k++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(seen.loaded, true, "the extensions event loads the Turn");
    assert.equal(seen.app, app, "and starts it on the app");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("install registers its hooks and waits for the extensions event to load the Turn", () => {
  set("location", { hash: "" });
  const { app, calls } = fakeApp();
  install(app);
  assert.deepEqual(Object.keys(calls.hash), ["turn", "scenario"]);
  assert.deepEqual(Object.keys(calls.on).sort(), ["extensions", "mapclick", "mode"]);
  assert.equal(calls.on.mapclick({}), false, "no Turn yet: the click is left to the City view");
  assert.equal(calls.on.mode(), undefined);
});

test("a link's turn= survives in the hash until the Turn has loaded", () => {
  set("location", { hash: "#turn=3" });
  const { app, calls } = fakeApp();
  install(app);
  assert.equal(calls.hash.turn.get(), "3", "a hash write before the Turn loads keeps the key");
  calls.hash.turn.set("review");
  assert.equal(calls.hash.turn.get(), "review", "and follows a link followed meanwhile");
  calls.hash.turn.set(null);
  assert.equal(calls.hash.turn.get(), null);
});

test("a link's scenario= is registered with core's hash state and survives until the Turn module has loaded", () => {
  set("location", { hash: "#scenario=warmup-2019" });
  const { app, calls } = fakeApp();
  install(app);
  assert.equal(calls.hash.scenario.get(), "warmup-2019", "core keeps only registered keys, so a write before the load keeps this one");
  assert.equal(calls.hash.turn.get(), null, "a Scenario link is not a Turn link");
  calls.hash.scenario.set("gas-spike-2022");
  assert.equal(calls.hash.scenario.get(), "gas-spike-2022");
  calls.hash.scenario.set(null);
  assert.equal(calls.hash.scenario.get(), null);
});

test("a return from GitHub is taken off the URL at install, and the rest of the URL stays", () => {
  const writes = [];
  set("history", { state: null, replaceState: (...args) => writes.push(args) });
  set("location", { pathname: "/", search: "?signin_error=account_too_new&joins_at=2026-12-12T00%3A00%3A00.000Z&x=1", hash: "#turn=review" });
  install(fakeApp().app);
  assert.deepEqual(writes, [[null, "", "/?x=1#turn=review"]]);

  writes.length = 0;
  set("location", { pathname: "/", search: "?signup_name=Ada", hash: "#turn=review" });
  install(fakeApp().app);
  assert.deepEqual(writes, [[null, "", "/#turn=review"]]);

  writes.length = 0;
  set("location", { pathname: "/", search: "?x=1", hash: "" });
  install(fakeApp().app);
  assert.deepEqual(writes, [], "a URL with none of them is left alone");
});

test("the splash held for a sign-in return is lifted when the Turn cannot start", async () => {
  set("location", { hash: "", search: "", pathname: "/" });
  let lifted = 0;
  const { app, calls } = fakeApp();
  app.endSplash = () => { lifted++; };
  const warn = console.warn;
  console.warn = () => {};
  try {
    install(app);
    calls.on.extensions();
    for (let k = 0; k < 200 && !lifted; k++) await new Promise((r) => setTimeout(r, 5));
  } finally {
    console.warn = warn;
  }
  assert.equal(lifted, 1, "a fake app cannot host the Turn, and the visitor must not be left on the splash");
});
