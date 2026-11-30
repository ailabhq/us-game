import { test } from "node:test";
import assert from "node:assert/strict";
import { bootPage, cityXY } from "./testkit.js";

const layer = (id, z, extra = {}) => ({ id, z, draw() {}, ...extra });

test("static layers draw in z order, a layer with an id already registered replaces it, and the ids stay stable among equal z", async (t) => {
  const { app } = await bootPage(t);
  app.registerStaticLayer(layer("b", 50));
  app.registerStaticLayer(layer("a", 20));
  app.registerStaticLayer(layer("c", 50));
  assert.deepEqual(app.staticLayers().map((l) => l.id), ["a", "b", "c"]);
  const replacement = layer("a", 90);
  app.registerStaticLayer(replacement);
  assert.deepEqual(app.staticLayers().map((l) => l.id), ["b", "c", "a"]);
  assert.equal(app.staticLayers().at(-1), replacement);
});

test("registering or removing a static layer re-renders the cached map", async (t) => {
  const { app, page, paint } = await bootPage(t);
  page.frames.run(16);
  const before = paint.static.length;
  const off = app.registerStaticLayer(layer("roads", 55));
  page.frames.run(32);
  assert.equal(paint.static.length, before + 1);
  assert.equal(off(), true);
  page.frames.run(48);
  assert.equal(paint.static.length, before + 2);
  assert.equal(app.unregisterStaticLayer("roads"), false, "already gone");
  app.registerStaticLayer(layer("rail", 56));
  assert.equal(app.unregisterStaticLayer("rail"), true, "by id");
  const l = layer("x", 1);
  app.registerStaticLayer(l);
  assert.equal(app.unregisterStaticLayer(l), true, "or by the layer itself");
  assert.deepEqual(app.staticLayers(), []);
});

test("the list of layers app.staticLayers() returns is a copy, and a layer without draw() is refused", async (t) => {
  const { app } = await bootPage(t);
  app.registerStaticLayer(layer("a", 1));
  app.staticLayers().length = 0;
  assert.equal(app.staticLayers().length, 1);
  assert.throws(() => app.registerStaticLayer({ id: "nodraw" }), /registerStaticLayer/);
  assert.throws(() => app.registerStaticLayer(null), /registerStaticLayer/);
});

test("hitLayer answers the layer's id and item for a point, or null", async (t) => {
  const { app } = await bootPage(t);
  const [x, y] = cityXY(app, "35620");
  assert.equal(app.hitLayer(x, y), null);
  app.registerStaticLayer(layer("sites", 65, { hit: () => "fort" }));
  assert.deepEqual(app.hitLayer(x, y), { layer: "sites", item: "fort" });
});

test("overlays draw in z order; one registered without an id is never replaced; unregistering takes one out", async (t) => {
  const { app, page, paint } = await bootPage(t);
  const drawn = () => (page.frames.run(16), paint.overlays.at(-1));
  const off = app.registerOverlay({ id: "a", name: "a20", z: 20, draw() {} });
  const anon1 = { name: "anon1", z: 10, draw() {} };
  app.registerOverlay(anon1);
  app.registerOverlay({ name: "anon2", z: 10, draw() {} });
  assert.deepEqual(drawn(), ["anon1", "anon2", "a20"]);
  app.registerOverlay({ id: "a", name: "a5", z: 5, draw() {} });
  assert.deepEqual(drawn(), ["a5", "anon1", "anon2"], "same id: replaced, and re-sorted");
  app.unregisterOverlay(anon1);
  assert.deepEqual(drawn(), ["a5", "anon2"]);
  app.unregisterOverlay("nothing here");
  off();
  assert.deepEqual(drawn(), ["anon2"], "the function register returned removes the overlay by its id");
  assert.throws(() => app.registerOverlay({ id: "nodraw" }), /registerOverlay/);
});

test("selectCity and selectState take ids, abbreviations and FIPS codes; an unknown one clears", async (t) => {
  const { app } = await bootPage(t);
  app.selectState("48", { fly: false });
  assert.equal(app.state.selectedState, app.w.raw.states.findIndex((s) => s.abbr === "TX"));
  app.selectState({ abbr: "CA" }, { fly: false });
  assert.equal(app.state.selectedState, app.w.raw.states.findIndex((s) => s.abbr === "CA"));
  app.selectCity("35620", { fly: false });
  assert.equal(app.state.selectedCity.id, "35620");
  app.selectCity(app.cityById.get("12060"), { fly: false });
  assert.equal(app.state.selectedCity.id, "12060");
  app.selectState("nope");
  assert.equal(app.state.selectedCity, null);
});

test("highlights and resource filters are state the next frame reads, and ask for one", async (t) => {
  const { app, page } = await bootPage(t);
  page.frames.run(16);
  app.setHighlight({ states: [0] });
  assert.deepEqual(app.state.highlight, { states: [0] });
  assert.equal(page.frames.pending, 1);
  app.setHighlight(null);
  assert.equal(app.state.highlight, null);
  app.setResourceFilter({ minValue: 3 });
  assert.deepEqual(app.state.resourceFilter, { minValue: 3 });
  app.setResourceFilter(undefined);
  assert.equal(app.state.resourceFilter, null);
});

test("setShowResources flips the layer through its button only when the build has resources", async (t) => {
  const { app } = await bootPage(t);
  const on = app.state.showResources;
  app.setShowResources(on);
  assert.equal(app.state.showResources, on, "already so: nothing to do");
  app.setShowResources(!on);
  assert.equal(app.state.showResources, !on);
  const none = await bootPage(t, { loaderOverride: { resources: { status: "missing" } } }).catch((e) => e);
  assert.ok(none instanceof Error || none.app.state.showResources === false);
});

test("loadData asks once, fills app.data, tells listeners once, and loadCounties is loadData('counties')", async (t) => {
  const { app, loader } = await bootPage(t);
  const heard = [];
  app.on("data", (d) => heard.push(d.name));
  const [first, second] = await Promise.all([app.loadData("districts"), app.loadData("districts")]);
  assert.equal(first, second);
  assert.equal(app.data.districts, first);
  assert.deepEqual(heard, ["districts"]);
  await app.loadData("districts");
  assert.equal(loader.asked.filter((u) => u === "data/districts.json").length, 3, "the loader keeps the answer; every call goes through it");
  assert.equal(await app.loadCounties(), app.data.counties);
  assert.ok("counties" in app.data);
});

test("loadData refuses a name that is not a file name, rejects a failure and asks again next time, and answers null for a missing file", async (t) => {
  let n = 0;
  const { app } = await bootPage(t, {
    loaderOverride: {
      infrastructure: { status: "missing" },
      disasters: () => (n++ ? { status: "ok", value: { ok: true } } : { status: "failed", error: "http_503" }),
    },
  });
  await assert.rejects(app.loadData("../secret"), /bad name/);
  await assert.rejects(app.loadData("a b"), /bad name/);
  await assert.rejects(app.loadData("disasters"), /http_503/);
  assert.ok(!("disasters" in app.data), "a failure is not an answer");
  assert.deepEqual(await app.loadData("disasters"), { ok: true });
  assert.equal(await app.loadData("infrastructure"), null);
});

test("stats() averages what the frames cost, and home() flies home and lets the link follow the camera again", async (t) => {
  const { app, page } = await bootPage(t);
  assert.deepEqual(Object.keys(app.stats()).sort(), ["frameAvg", "frameLast", "staticAvg", "staticLast"]);
  page.frames.run(16);
  const s = app.stats();
  assert.ok(Number.isFinite(s.frameAvg) && Number.isFinite(s.staticAvg));
  app.flyTo(2000, 1000, 1);
  app.home();
  assert.ok(app.cam.flight);
  const home = app.cam.flight;
  assert.equal(home.s1, app.cam.clampScale(home.s1));
});

test("visibleArea, isMobile, cellAt and hitCity answer for the page as it is", async (t) => {
  const { app, page } = await bootPage(t);
  assert.deepEqual(app.visibleArea(), { x0: 0, y0: 40, x1: 1600, y1: 900 });
  assert.equal(app.isMobile(), false);
  page.mobile = true;
  assert.equal(app.isMobile(), true);
  const [x, y] = cityXY(app, "35620");
  assert.equal(app.cellAt(x, y), app.cityById.get("35620").cell);
  assert.equal(app.hitCity(x, y), null, "banners are not painted here, so no plate is under the pointer");
});

test("modes: setMode enters, exits the previous one, tells listeners and the link; an unknown mode is refused", async (t) => {
  const { app } = await bootPage(t);
  const log = [];
  app.registerMode("a", { enter: (p) => log.push(["enter a", p]), exit: () => log.push(["exit a"]) });
  app.registerMode("b", { enter: () => log.push(["enter b"]) });
  app.on("mode", (m) => log.push(["mode", m.name, m.prev]));
  app.setMode("a", { k: 1 });
  assert.equal(app.mode, "a");
  assert.deepEqual(app.modeParams, { k: 1 });
  assert.equal(app.hasMode("a"), true);
  assert.equal(app.setMode("zzz"), false);
  app.setMode("b");
  assert.deepEqual(log, [["enter a", { k: 1 }], ["mode", "a", null], ["exit a"], ["enter b"], ["mode", "b", "a"]]);
  app.setMode(null);
  assert.equal(app.mode, null);
});

test("the hash an extension registers is written and read through the page's link", async (t) => {
  const { app, page } = await bootPage(t);
  let current = null;
  app.hash.register("layers", { get: () => current, set: (v) => (current = v) });
  current = "roads";
  app.hash.flush();
  assert.ok(page.location.hash.includes("layers=roads"));
  page.location.hash = "#layers=rail";
  page.win.fire("popstate", {});
  assert.equal(current, "rail");
  assert.throws(() => app.hash.register("lens", { get() {}, set() {} }), /reserved/);
});
