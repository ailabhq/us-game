import { test } from "node:test";
import assert from "node:assert/strict";
import { BuildMissing } from "./coreFiles.js";
import { boot } from "./boot.js";
import { bootPage, dataLoader, fakeWidgets, installPage, stubPaint, until } from "./testkit.js";

// What the extensions in web/js/ext/ and docs/DATA_CONTRACTS.md ("Browser extension API") rely on from `app`, by kind.
// An extension that calls something missing from here fails at install, in the visitor's browser, with nothing to catch it.
const FUNCTIONS = [
  "loadData", "loadCounties", "requestDraw", "invalidate", "registerOverlay", "unregisterOverlay", "registerStaticLayer",
  "unregisterStaticLayer", "staticLayers", "hitLayer", "setHighlight", "highlightBounds", "setResourceFilter", "setShowResources",
  "selectCity", "selectState", "clearSelection", "setLens", "registerLens", "setBand", "flyTo", "fitBounds", "home", "visibleArea",
  "isMobile", "cellAt", "hitResource", "hitCity", "on", "off", "emit", "registerMode", "setMode", "hasMode", "stats", "shareInfo",
  "endSplash",
];
const OBJECTS = ["data", "w", "cam", "state", "cityById", "lensById", "hash", "ui", "panels", "search", "share", "help", "lensDock", "reports", "pedia", "minimap", "url", "perf", "layerZ"];

test("the app handed to extensions carries everything they use, and window.__app is that same object", async (t) => {
  const seen = [];
  const { app } = await bootPage(t, {
    install: async (a) => seen.push({ same: a === window.__app, functions: FUNCTIONS.filter((k) => typeof a[k] !== "function"), objects: OBJECTS.filter((k) => a[k] == null) }),
  });
  assert.deepEqual(seen, [{ same: true, functions: [], objects: [] }], "complete when the first extension installs");
  assert.deepEqual(Object.keys(app.hash).sort(), ["flush", "register", "soon", "update", "value"]);
  assert.deepEqual(Object.keys(app.panels).sort(), ["city", "close", "element", "state"]);
  assert.equal(app.mode, null);
  assert.ok("modeParams" in app);
  for (const k of ["nation", "world", "cities", "states", "lenses", "resources", "sources"]) assert.ok(k in app.data, `app.data.${k}`);
});

test("the core files are asked for in one batch, required first, after the snapshot module has been asked for", async (t) => {
  const log = [];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = installPage(t);
  const { widgets } = fakeWidgets();
  const loader = dataLoader();
  const ask = loader.load.bind(loader);
  loader.load = (url, o) => (log.push(url), ask(url, o));
  const running = boot({
    loader, widgets, paint: stubPaint().paint, install: async () => {},
    loadSnapshot: () => (log.push("snapshot"), Promise.resolve(null)),
  });
  assert.deepEqual(log, ["snapshot", ...["world", "cities", "nation", "lenses", "sources", "resources", "states"].map((n) => `data/${n}.json`)]);
  await running;
  assert.ok(page.el("map"));
});

test("a required file that is missing stops the boot with BuildMissing, and a missing or failed optional one does not", async (t) => {
  await assert.rejects(bootPage(t, { loaderOverride: { nation: { status: "missing" } } }), (err) => err instanceof BuildMissing && err.names.join() === "nation");
});

test("optional files that failed or are missing let the map start without them, and the page says which", async (t) => {
  const { app, page } = await bootPage(t, {
    loaderOverride: { lenses: { status: "failed", error: "network" }, sources: { status: "missing" }, states: { status: "failed", error: "http_503" } },
  });
  assert.deepEqual(app.data.lenses, { vintage: "", groups: [], lenses: [] });
  assert.deepEqual(app.data.sources, []);
  assert.equal(app.data.states, null);
  assert.ok(app.cam.scale > 0, "the map is framed");
  const toast = page.el("toast");
  assert.equal(toast.hidden, false, "a toast is up");
  assert.ok(toast.textContent.includes("Lenses") && toast.textContent.includes("State details"), "it names the files that failed");
  assert.ok(!toast.textContent.includes("Sources"), "and not the one that is merely missing");
});

test("home is framed before the link's camera is applied, so a link's zoom is relative to home", async (t) => {
  const { app, page } = await bootPage(t, { hash: "#city=35620&at=3000,1500,1" });
  assert.equal(app.state.selectedCity?.id, "35620");
  assert.deepEqual([app.cam.x, app.cam.y], [3000, 1500]);
  assert.ok(Math.abs(app.cam.scale - app.cam.fitScale * 2) < 1e-9, "one zoom level in from the home fit");
  assert.equal(page.location.hash, "#city=35620&at=3000,1500,1");
});

test("a link to a state selects it, and a link's lens that no one has registered waits for an extension to", async (t) => {
  const { app } = await bootPage(t, { hash: "#state=tx&lens=nope" });
  assert.equal(app.state.selectedState, app.w.raw.states.findIndex((s) => s.abbr === "TX"));
  assert.equal(app.state.lens, null);
  app.registerLens({ ...app.data.lenses.lenses[0], id: "nope" });
  assert.equal(app.state.lens?.id, "nope", "registered later, the link's lens is applied");
});

test("the splash goes at once on an ordinary load", async (t) => {
  const { page } = await bootPage(t);
  assert.equal(page.el("loading").removed, true);
});

test("after a sign-in return the splash waits for the Turn sheet to lift it", async (t) => {
  const { app, page } = await bootPage(t, { search: "?signup_name=Ada" });
  const splash = page.el("loading");
  assert.equal(splash.removed, false);
  assert.ok(splash.textContent.length > 0, "it says what it is waiting for");
  app.endSplash();
  assert.equal(splash.removed, true);
});

test("a sign-in return's splash ends as soon as the extensions are in without a Turn sheet", async (t) => {
  const { app, page, made } = await bootPage(t, { search: "?signin_error=x" });
  app.emit("extensions", ["./cityView/index.js"]);
  assert.equal(page.el("loading").removed, true);
  assert.equal(made.dock.settled, 1, "the lens dock settles once the extensions are in");
});

test("a sign-in return's splash is left to the Turn sheet when it installs, and ends at the ceiling if it never does", async (t) => {
  const { app, page } = await bootPage(t, { search: "?signin_error=x" });
  app.emit("extensions", ["./predict/index.js"]);
  assert.equal(page.el("loading").removed, false);
  t.mock.timers.tick(6000);
  assert.equal(page.el("loading").removed, true, "a Turn that never answers does not hold the map");
});

test("the small map-layer files are asked for after the first frame, once, and not before", async (t) => {
  const { app, page, loader } = await bootPage(t);
  const eager = ["infrastructure", "military", "wonders", "trade"].map((n) => `data/${n}.json`);
  assert.deepEqual(loader.asked.filter((u) => eager.includes(u)), [], "not while the first frame is being built");
  page.frames.run(16);
  t.mock.timers.tick(0);
  t.mock.timers.tick(400);
  await until(() => ["infrastructure", "military", "wonders", "trade"].every((n) => n in app.data));
  assert.deepEqual(loader.asked.filter((u) => eager.includes(u)), eager);
  assert.ok("infrastructure" in app.data, "the answer is in app.data");
});

test("a core file that failed at boot is adopted when it arrives, and the page says so", async (t) => {
  let tries = 0;
  const { app, made, page } = await bootPage(t, {
    loaderOverride: { lenses: async () => (tries++ ? dataLoader().load("data/lenses.json") : { status: "failed", error: "network" }) },
  });
  assert.equal(app.data.lenses.lenses.length, 0);
  t.mock.timers.tick(5000);
  await until(() => app.data.lenses.lenses.length > 0);
  assert.ok(app.data.lenses.lenses.length > 0, "the lenses are in");
  assert.equal(made.dock.added.length, app.data.lenses.lenses.length, "each went into the lens dock");
  assert.ok(made.reports.updates.some((u) => "lensVintage" in u), "the reports learn the vintage");
  assert.equal(page.el("toast").hidden, false);
  assert.ok(page.el("toast").textContent.includes("Lenses"), "the toast names what arrived");
});
