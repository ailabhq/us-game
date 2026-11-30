import { test } from "node:test";
import assert from "node:assert/strict";
import { bootPage, El } from "./testkit.js";

const NYC = "35620";

test("the share file is named for the lens and the selection, and says terrain when there is no lens", async (t) => {
  const { app, made } = await bootPage(t);
  const name = made.share.opts.fileName;
  assert.equal(name(), "united-states-terrain.png");
  const lens = app.data.lenses.lenses[0];
  app.setLens(lens.id);
  app.selectCity(NYC, { fly: false });
  const city = app.cityById.get(NYC).name.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  assert.equal(name(), `united-states-${lens.id}-${city}.png`);
  app.selectState("TX", { fly: false });
  assert.ok(name().endsWith("-texas.png"), "a state is named by its name");
});

test("the share info carries the lens, the selection and a value formatter the card reads", async (t) => {
  const { app } = await bootPage(t);
  assert.equal(app.shareInfo().selection, null);
  app.selectCity(NYC, { fly: false });
  assert.deepEqual(app.shareInfo().selection, { kind: "city", name: app.cityById.get(NYC).name });
  const lens = app.data.lenses.lenses[0];
  app.setLens(lens.id);
  assert.equal(app.shareInfo().lens, lens);
  assert.equal(typeof app.shareInfo().formatValue(lens, 0.5), "string");
});

test("the share map renders the current view through the snapshot module, without banners, and only the layers and overlays meant for share images", async (t) => {
  const calls = [];
  const snapshot = { renderToCanvas: (...args) => calls.push(args) };
  const { app } = await bootPage(t, { loadSnapshot: async () => snapshot });
  app.registerStaticLayer({ id: "keep", z: 10, draw() {} });
  app.registerStaticLayer({ id: "skip", z: 11, draw() {}, snapshot: false });
  app.registerOverlay({ id: "ov-yes", z: 10, snapshot: true, draw() {} });
  app.registerOverlay({ id: "ov-no", z: 10, draw() {} });
  app.registerOverlay({ id: "ov-high", z: 150, snapshot: true, draw() {} });
  const target = new El("share");
  assert.equal(app.shareInfo().renderMap(target, 1600, 900), true);
  assert.equal(calls.length, 1);
  const [canvas, snapCam, w, shot, , opts] = calls[0];
  assert.equal(canvas, target);
  assert.equal(shot.hoverCell, -1, "the pointer is not in the picture");
  assert.equal(opts.banners, false, "banners go on after the vignette");
  assert.deepEqual(opts.staticLayers.map((l) => l.id), ["keep"]);
  assert.deepEqual(opts.overlays.map((o) => o.id), ["ov-yes"], "overlays under the banners that opted in");
  assert.equal(w, app.w);
  assert.ok(snapCam.scale > 0 && opts.dpr >= 1 && opts.dpr <= 2);
  assert.ok(snapCam.x >= 0 && snapCam.x <= app.cam.worldW, "the frame stays inside the world");
});
