import { test } from "node:test";
import assert from "node:assert/strict";
import { createModel, loadCore, waitToRetry } from "./data.js";
import { RETRY_MS } from "./coreFiles.js";
import { bootPage, dataLoader, El, until } from "./testkit.js";

const ok = (value) => ({ status: "ok", value });

test("the splash says which file failed and why, and the visitor can ask again at once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const el = new El("loading");
  el.querySelector = () => button;
  const button = {};
  let done = false;
  const waiting = waitToRetry([{ name: "world", error: "http_503" }, { name: "cities", error: "network" }], 0, el).then(() => (done = true));
  assert.ok(el.classes.has("error"));
  assert.ok(el.innerHTML.includes("data/world.json") && el.innerHTML.includes("http_503"), "the first failure is named");
  assert.ok(el.innerHTML.includes("boot-retry"), "with a button to try now");
  button.onclick();
  await waiting;
  assert.equal(done, true);
  assert.equal(el.classes.has("error"), false, "the splash goes back to its waiting text");
  assert.ok(el.textContent.length > 0);
});

test("the splash asks again by itself after 5 s, then 15 s, then every 30 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const el = new El("loading");
  el.querySelector = () => ({});
  for (const [attempt, ms] of [[0, RETRY_MS[0]], [1, RETRY_MS[1]], [2, RETRY_MS[2]], [9, RETRY_MS[2]]]) {
    let done = false;
    waitToRetry([{ name: "world", error: "network" }], attempt, el).then(() => (done = true));
    t.mock.timers.tick(ms - 1);
    await Promise.resolve();
    assert.equal(done, false, `attempt ${attempt} waits the full ${ms} ms`);
    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(done, true);
  }
});

test("a required file that fails once is asked again after the pause and the page starts with what arrives", async () => {
  const loader = dataLoader({ cities: (() => { let n = 0; return () => (n++ ? dataLoader().load("data/cities.json") : { status: "failed", error: "network" }); })() });
  const pauses = [];
  const core = await loadCore({ loader, onLate() {}, pause: async (failures, attempt) => void pauses.push([failures.map((f) => f.name), attempt]) });
  assert.deepEqual(pauses, [[["cities"], 0]]);
  assert.equal(loader.asked.filter((u) => u === "data/cities.json").length, 2, "the file that failed is asked again");
  assert.ok(core.cities.length > 0);
});

test("a late optional file waits for the page to be ready before it is applied", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const late = [];
  const answers = { states: [{ status: "failed", error: "network" }, ok([{ name: "X" }])] };
  const loader = { load: async (url) => answers[url.slice(5, -5)]?.shift() ?? ok(url === "data/world.json" ? { w: 1 } : []) };
  const core = await loadCore({ loader, onLate: (name, value) => late.push([name, value]), pause: async () => {} });
  assert.equal(core.optional.failed("states"), true);
  t.mock.timers.tick(RETRY_MS[0]);
  await until(() => !core.optional.failed("states"));
  await Promise.resolve();
  assert.deepEqual(late, [], "the page is still booting");
  core.markReady();
  await Promise.resolve();
  assert.deepEqual(late, [["states", [{ name: "X" }]]]);
});

test("the model falls back to an empty lens file, no sources and no state details when the optional files are absent or not what they should be", async () => {
  const core = await loadCore({ loader: dataLoader({ lenses: ok({ nonsense: true }), sources: ok({ not: "a list" }), states: ok("no"), resources: { status: "missing" } }), onLate() {} });
  const model = createModel(core);
  assert.deepEqual(model.lenses, { vintage: "", groups: [], lenses: [] });
  assert.deepEqual(model.sources, []);
  assert.equal(model.states, null);
  assert.equal(model.resources, null);
  assert.equal(model.w.resources, null);
  assert.equal(model.lensById.size, 0);
  assert.equal(model.cityById.get("35620").id, "35620");
  assert.equal(model.failed("lenses"), false);
});

test("a lens file that arrives late adds its lenses and groups, but a lens an extension registered under the same id stays", async (t) => {
  let tries = 0;
  const { app, made, page } = await bootPage(t, {
    loaderOverride: { lenses: async () => (tries++ ? dataLoader().load("data/lenses.json") : { status: "failed", error: "network" }) },
  });
  const full = (await dataLoader().load("data/lenses.json")).value;
  const mine = { ...full.lenses[0], name: "Mine" };
  app.registerLens(mine);
  t.mock.timers.tick(RETRY_MS[0]);
  await until(() => app.data.lenses.lenses.length > 1);
  assert.equal(app.lensById.get(mine.id), mine, "the extension's lens was not replaced");
  assert.equal(app.data.lenses.lenses.length, full.lenses.length);
  assert.equal(app.data.lenses.vintage, full.vintage);
  assert.ok(full.groups.every((g) => app.data.lenses.groups.some((x) => x.id === g.id)));
  assert.equal(made.dock.added.filter((id) => id === mine.id).length, 1, "and the dock did not get it twice");
  assert.ok(page.el("toast").textContent.includes("Lenses"));
});

test("a resources file that arrives late turns the layer on and shows its button", async (t) => {
  let tries = 0;
  const { app, page, paint } = await bootPage(t, {
    loaderOverride: { resources: async () => (tries++ ? dataLoader().load("data/resources.json") : { status: "failed", error: "network" }) },
  });
  assert.equal(app.state.showResources, false);
  assert.equal(page.el("btn-res").hidden, true);
  page.frames.run(16);
  const rendered = paint.static.length;
  t.mock.timers.tick(RETRY_MS[0]);
  await until(() => app.state.showResources);
  assert.equal(page.el("btn-res").hidden, false);
  assert.ok(app.data.resources && app.w.resources);
  page.frames.run(32);
  assert.equal(paint.static.length, rendered + 1, "the cached map re-renders with the resources in it");
});

test("a state details file that arrives late updates search and reports and re-opens the state panel that is showing", async (t) => {
  let tries = 0;
  const { app, made, page } = await bootPage(t, {
    loaderOverride: { states: async () => (tries++ ? dataLoader().load("data/states.json") : { status: "failed", error: "network" }) },
  });
  app.selectState("TX", { fly: false });
  const shown = made.panels.filter(([kind]) => kind === "state").length;
  const before = tries;
  t.mock.timers.tick(RETRY_MS[0]);
  await until(() => app.data.states);
  assert.ok(before >= 1);
  assert.ok(made.search.states.some((s) => s.population != null), "search gets the populations");
  assert.ok(made.reports.updates.some((u) => Array.isArray(u.states)));
  assert.equal(made.panels.filter(([kind]) => kind === "state").length, shown + 1, "the open panel is drawn again with the details");
  assert.equal(made.panels.filter(([kind]) => kind === "state").at(-1)[2].states, app.data.states);
  assert.ok(page.el("toast").textContent.includes("State details"));
});

test("a file that turns out to be missing when it finally answers changes nothing and says nothing", async (t) => {
  let tries = 0;
  const { app, page } = await bootPage(t, {
    loaderOverride: { sources: async () => (tries++ ? { status: "missing" } : { status: "failed", error: "network" }) },
  });
  page.el("toast").hidden = true;
  t.mock.timers.tick(RETRY_MS[0]);
  await until(() => tries > 1);
  await Promise.resolve();
  assert.equal(page.el("toast").hidden, true);
  assert.deepEqual(app.data.sources, []);
});
