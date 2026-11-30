import { test } from "node:test";
import assert from "node:assert/strict";
import { Camera } from "../camera.js";
import { createRenderer } from "./renderCache.js";
import { newSession } from "./view.js";
import { installPage, smallWorld } from "./testkit.js";

/** A renderer over the small world with paint recorders, a camera at scale 2 centred on the world, and a 800 x 600 canvas. */
function mount(t, { docks = { l: 0, r: 0, open: false }, animating = false } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] }); // the idle warm-up and the animation step are timers; none outlives the test
  const page = installPage(t, { width: 800, height: 600 });
  const { world, w } = smallWorld();
  const cam = new Camera(world.width, world.height);
  cam.resize(800, 600);
  cam.scale = 2;
  cam.x = world.width / 2;
  cam.y = world.height / 2;
  const calls = { static: [], overlay: 0, banners: 0, warm: [], overlays: [], highlight: 0 };
  const paint = {
    drawStatic: (_ctx, vp, _w, o) => calls.static.push({ vp, layers: o.layers.map((l) => l.id), lens: o.lens }),
    drawOverlay: () => calls.overlay++,
    drawBanners: () => (calls.banners++, [{ x: 10, y: 10, w: 20, h: 20, city: { id: "c1" } }]),
    drawHighlight: () => calls.highlight++,
    drawOverlays: (_ctx, _cam, _list, _app, range) => calls.overlays.push(range),
    warmSprites: (_ctx, vp) => calls.warm.push(vp),
    isAnimating: () => animating,
    OCEAN_BG: "#012",
  };
  const parts = { minimap: { draws: 0, draw() { this.draws++; } }, url: { schedules: 0, schedule() { this.schedules++; } } };
  const events = [];
  const state = { lens: null, band: null, showResources: false, selectedCity: null, selectedState: null, resourceFilter: null, highlight: null };
  const staticLayers = [];
  const overlays = [];
  const canvas = page.el("map");
  canvas.width = 800;
  canvas.height = 600;
  const session = newSession();
  const renderer = createRenderer({
    canvas, cam, w, nation: { yields: [] }, model: { resources: null, cityById: new Map() }, state, session, staticLayers, overlays,
    app: {}, dockState: () => docks, emitCamera: () => events.push("camera"), parts, paint,
  });
  return { page, cam, calls, parts, events, state, staticLayers, overlays, session, renderer, canvas, world };
}

test("the first frame renders the static map once, and a still camera then only blits it", (t) => {
  const m = mount(t);
  m.renderer.draw(false);
  assert.equal(m.calls.static.length, 1);
  m.renderer.draw(false);
  m.renderer.draw(false);
  assert.equal(m.calls.static.length, 1, "nothing changed, so the cache is reused");
  assert.equal(m.calls.banners, 3, "banners, overlays and the minimap still draw every frame");
  assert.equal(m.parts.minimap.draws, 3);
  assert.ok(m.canvas.getContext().calls.some(([k]) => k === "drawImage"), "the cache is blitted into the canvas");
  assert.equal(m.calls.static[0].vp.cssW, 800 + 2 * 160, "the cache reaches 160 css px beyond each edge");
});

test("a short pan is a blit, and a pan that runs off the cache re-renders it leading the way it went", (t) => {
  const m = mount(t);
  m.renderer.draw(false);
  m.cam.panBy(-100, 0); // dragging the map left: the view moves right in the world
  m.renderer.draw(true);
  assert.equal(m.calls.static.length, 1);
  m.cam.panBy(-200, 0);
  m.renderer.draw(true);
  assert.equal(m.calls.static.length, 2);
  const { vp } = m.renderer.cache;
  const v = m.cam.view();
  assert.ok(vp.x1 - v.x1 > v.x0 - vp.x0, "the new cache reaches further to the right, where the pan is heading");
});

test("a zoom is blitted scaled while it moves and re-rendered once it settles", (t) => {
  const m = mount(t);
  m.renderer.draw(false);
  m.cam.scale = 2.4;
  m.renderer.draw(true);
  assert.equal(m.calls.static.length, 1, "moving: the old cache is scaled");
  m.renderer.draw(false);
  assert.equal(m.calls.static.length, 2, "settled: rendered at the new scale");
  assert.equal(m.calls.static[1].vp.s, 2.4);
  m.cam.scale = 5.2;
  m.renderer.draw(true);
  assert.equal(m.calls.static.length, 3, "a zoom-in past twice the cache's scale would blur, so it re-renders even while moving");
});

test("a pinch counts as moving: the cache is scaled until the fingers lift", (t) => {
  const m = mount(t);
  m.renderer.draw(false);
  m.session.gestureZoom = true;
  m.cam.scale = 2.2;
  m.renderer.draw(false);
  assert.equal(m.calls.static.length, 1);
  m.session.gestureZoom = false;
  m.renderer.draw(false);
  assert.equal(m.calls.static.length, 2);
});

test("what the cache shows is part of its key: lens, band, resources, dpr, size, selected city, resource filter and each layer's id, visibility and sig", (t) => {
  const m = mount(t);
  let n = 0;
  const expectRender = (what, change) => {
    m.renderer.draw(false);
    const before = m.calls.static.length;
    change();
    m.renderer.draw(false);
    assert.equal(m.calls.static.length, before + 1, `${what} re-renders the cache`);
  };
  expectRender("a lens", () => (m.state.lens = { id: "income" }));
  expectRender("a band", () => (m.state.band = [1, 2]));
  expectRender("the resources switch", () => (m.state.showResources = true));
  expectRender("a pixel ratio", () => (m.session.dpr = 2));
  expectRender("a new size", () => m.cam.resize(900, 600));
  expectRender("a selected city", () => (m.state.selectedCity = { id: "c9" }));
  expectRender("a resource filter", () => (m.state.resourceFilter = { minValue: 3 }));
  const layer = { id: "roads", draw() {}, sig: () => `v${n}`, visible: () => true };
  expectRender("a registered layer", () => m.staticLayers.push(layer));
  expectRender("a layer's own sig", () => n++);
  expectRender("a layer hiding", () => (layer.visible = () => false));
  m.renderer.draw(false);
  const settled = m.calls.static.length;
  m.state.hoverCell = 12;
  m.state.highlight = { states: [0] };
  m.renderer.draw(false);
  assert.equal(m.calls.static.length, settled, "a hover or a highlight is drawn over the cache, not into it");
  assert.equal(m.calls.highlight, 1);
});

test("dropping the cache re-renders it, and a layer that throws in sig() does not stop the frame", (t) => {
  const m = mount(t);
  m.staticLayers.push({ id: "bad", draw() {}, sig() { throw new Error("boom"); } });
  const warn = t.mock.method(console, "error", () => {});
  m.renderer.draw(false);
  assert.equal(m.calls.static.length, 1);
  assert.ok(warn.mock.callCount() >= 1, "the failure is reported");
  m.renderer.dropCache();
  m.renderer.draw(false);
  assert.equal(m.calls.static.length, 2);
});

test("banner plates stay clear of an open dock on a desktop and ignore it on a phone", (t) => {
  const m = mount(t, { docks: { l: 420, r: 0, open: true } });
  m.renderer.draw(false);
  assert.deepEqual(m.state.bannerBounds, { x0: 420, x1: 800 });
  m.page.mobile = true;
  m.renderer.draw(false);
  assert.equal(m.state.bannerBounds, null);
});

test("overlays draw under and over the banners by z, and the banner hit boxes are kept for the pointer", (t) => {
  const m = mount(t);
  m.overlays.push({ id: "o", draw() {} });
  m.renderer.draw(false);
  assert.deepEqual(m.calls.overlays, [{ dpr: 1, zMax: 100 }, { dpr: 1, zMin: 100 }]);
  assert.equal(m.renderer.hits()[0].city.id, "c1");
});

test("asking for a draw many times queues one frame; the frame tells the link and the camera event once per change", (t) => {
  const m = mount(t);
  m.renderer.requestDraw();
  m.renderer.requestDraw();
  assert.equal(m.page.frames.pending, 1);
  m.page.frames.run(100);
  assert.equal(m.parts.url.schedules, 1);
  assert.deepEqual(m.events, ["camera"]);
  m.renderer.requestDraw();
  m.page.frames.run(120);
  assert.equal(m.parts.url.schedules, 1, "the camera did not change");
  assert.deepEqual(m.events, ["camera"]);
  m.cam.x += 5;
  m.renderer.requestDraw();
  m.page.frames.run(140);
  assert.equal(m.parts.url.schedules, 2);
  assert.deepEqual(m.events, ["camera", "camera"]);
});

test("while the camera flies the frame keeps asking for the next one, and the link follows the destination", (t) => {
  const m = mount(t);
  m.cam.flyTo(m.cam.x + 50, m.cam.y, 3, 700);
  m.renderer.requestDraw();
  m.page.frames.run(100);
  assert.equal(m.page.frames.pending, 1, "still moving: another frame is queued");
  const schedules = m.parts.url.schedules;
  m.page.frames.run(116);
  assert.equal(m.parts.url.schedules, schedules, "the destination did not change mid-flight");
});

test("a selected state's pulsing border keeps redrawing gently while the camera rests", (t) => {
  const m = mount(t, { animating: true });
  m.renderer.requestDraw();
  m.page.frames.run(100);
  assert.equal(m.page.frames.pending, 0);
  t.mock.timers.tick(33);
  assert.equal(m.page.frames.pending, 1, "a redraw was asked for after one animation step");
});

test("once the view settles, idle time paints the sprites for the next zoom steps in and out, and a camera move abandons it", (t) => {
  const m = mount(t);
  m.renderer.draw(false);
  t.mock.timers.tick(250);
  const scales = new Set(m.calls.warm.map((vp) => vp.s));
  assert.deepEqual([...scales].sort(), [1.6, 2.5], "one wheel notch in and one out");
  assert.equal(m.calls.warm.length, 12, "six strips each");
  m.calls.warm.length = 0;
  m.renderer.draw(false);
  m.renderer.dropCache();
  m.cam.x += 1; // the view moved before the idle callback ran
  t.mock.timers.tick(250);
  assert.equal(m.calls.warm.length, 0);
});
