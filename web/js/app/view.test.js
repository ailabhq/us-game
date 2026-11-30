import { test } from "node:test";
import assert from "node:assert/strict";
import { Camera } from "../camera.js";
import { createDockState, createView, newSession } from "./view.js";
import { installPage, smallWorld } from "./testkit.js";

/** A view over the small world, on a page `width` x `height`. `docks` is what the extension UI reports; change it, then call view.onDocksChanged(). */
function mount(t, { width = 1600, height = 900, mobile = false } = {}) {
  const page = installPage(t, { width, height, mobile });
  const { world, w } = smallWorld();
  const cam = new Camera(world.width, world.height);
  const session = newSession();
  const parts = { url: { schedules: 0, schedule() { this.schedules++; } }, ui: null };
  const docks = { left: 0, right: 0 };
  parts.ui = { dockWidth: (side) => docks[side], isDockOpen: (side) => docks[side] > 0 };
  const draws = { n: 0 };
  const events = { emitted: [], emit(name, payload) { this.emitted.push([name, payload]); } };
  const canvas = page.el("map");
  const panelEl = page.el("city-panel");
  panelEl.hidden = true;
  const view = createView({ cam, w, world, canvas, session, panelEl, dockState: createDockState(parts), requestDraw: () => draws.n++, events, parts });
  return { page, w, cam, session, parts, docks, draws, events, canvas, panelEl, view };
}

/** Lands the camera where its flight was going. */
function arrive(cam) {
  const f = cam.flight;
  cam.stop();
  cam.x = f.x1;
  cam.y = f.y1;
  cam.scale = f.s1;
}

const center = (a) => [(a.x0 + a.x1) / 2, (a.y0 + a.y1) / 2];
const near = (actual, expected, eps = 1e-6) => assert.ok(Math.abs(actual - expected) < eps, `${actual} is not ${expected}`);

test("resize sizes the canvas for the pixel ratio and frames the whole land in the visible area", (t) => {
  const m = mount(t);
  m.page.win.devicePixelRatio = 2;
  m.view.resize();
  assert.deepEqual([m.canvas.width, m.canvas.height], [3200, 1800]);
  assert.deepEqual([m.cam.w, m.cam.h], [1600, 900]);
  const area = m.view.visibleArea(false, false);
  const [sx, sy] = m.cam.toScreen((m.view.landBox.x0 + m.view.landBox.x1) / 2, (m.view.landBox.y0 + m.view.landBox.y1) / 2);
  const [ax, ay] = center(area);
  near(sx, ax);
  near(sy, ay);
  const [bx0, by0] = m.cam.toScreen(m.view.landBox.x0, m.view.landBox.y0);
  const [bx1, by1] = m.cam.toScreen(m.view.landBox.x1, m.view.landBox.y1);
  assert.ok(bx0 >= area.x0 && by0 >= area.y0 && bx1 <= area.x1 && by1 <= area.y1, "the land fits inside the visible area");
  assert.equal(m.cam.scale, m.cam.fitScale);
  assert.ok(m.cam.minScale < m.cam.scale, "the furthest zoom-out lies beyond the home view");
  assert.deepEqual(m.events.emitted.at(-1), ["resize", { w: 1600, h: 900, dpr: 2 }]);
  assert.ok(m.draws.n > 0, "a resize asks for a redraw");
});

test("a resize refits the home view until the visitor moves the map, then leaves the camera where it is", (t) => {
  const m = mount(t);
  m.view.resize();
  const home = [m.cam.x, m.cam.y, m.cam.scale];
  m.page.win.innerWidth = 1200;
  globalThis.innerWidth = 1200;
  m.view.resize();
  assert.notDeepEqual([m.cam.x, m.cam.y, m.cam.scale], home, "still home: refit to the new size");
  m.view.moved();
  m.cam.x += 55;
  const kept = [m.cam.x, m.cam.y, m.cam.scale];
  globalThis.innerWidth = 1500;
  m.view.resize();
  assert.deepEqual([m.cam.x, m.cam.y, m.cam.scale], kept);
});

test("a viewport too small to be real is not framed", (t) => {
  const m = mount(t, { width: 120, height: 120 });
  m.view.resize();
  assert.equal(m.cam.scale, 1, "the camera keeps its starting scale until the layout is real");
  assert.equal(m.view.home(), false);
});

test("moving the map by hand stops the refit, hides the tooltip and schedules the link", (t) => {
  const m = mount(t);
  m.page.el("tooltip").hidden = false;
  m.session.dockFramed = true;
  m.view.moved();
  assert.equal(m.session.userMoved, true);
  assert.equal(m.session.dockFramed, false);
  assert.equal(m.page.el("tooltip").hidden, true);
  assert.equal(m.parts.url.schedules, 1);
});

test("on a desktop an open dock and an open panel take their share of the screen, on a phone a sheet takes the lower half", (t) => {
  const m = mount(t);
  m.view.resize();
  assert.deepEqual(m.view.visibleArea(false, false), { x0: 0, y0: 40, x1: 1600, y1: 900 });
  m.docks.left = 460;
  m.docks.right = 300;
  const docked = m.view.visibleArea(false, true);
  assert.deepEqual([docked.x0, docked.x1], [460, 1300]);
  m.panelEl.hidden = false;
  assert.equal(m.view.visibleArea().x1, 1300 - 394, "an open panel narrows it by its width");
  m.page.mobile = true;
  m.docks.left = m.docks.right = 0;
  m.panelEl.hidden = true;
  assert.equal(m.view.visibleArea().y1, 900 - 56, "a phone keeps the bottom bar clear");
  m.panelEl.hidden = false;
  assert.equal(m.view.visibleArea().y1, 900 * 0.45, "a phone's open panel is a sheet over the lower half");
});

test("an opened dock re-frames the land beside it from the home view, and closing the last one goes home", (t) => {
  const m = mount(t);
  m.view.resize();
  const home = m.view.homeView();
  m.docks.left = 460;
  m.view.onDocksChanged();
  assert.ok(m.cam.flight, "the camera flies to fit the land into what the dock leaves");
  assert.equal(m.session.dockFramed, true);
  assert.equal(m.session.userMoved, true);
  assert.ok(m.cam.flight.s1 < home.s, "less room, so further out");
  arrive(m.cam);
  const [sx] = m.cam.toScreen((m.view.landBox.x0 + m.view.landBox.x1) / 2, 0);
  near(sx, (460 + 1600) / 2, 1e-3);
  m.docks.left = 0;
  m.view.onDocksChanged();
  near(m.cam.flight.x1, home.x);
  near(m.cam.flight.s1, home.s);
  assert.equal(m.session.userMoved, false);
  assert.equal(m.session.dockFramed, false);
});

test("a dock opening over a map the visitor moved keeps the same point in the middle of the usable area", (t) => {
  const m = mount(t);
  m.view.resize();
  m.view.moved();
  m.cam.x += 120;
  m.cam.y -= 40;
  const before = m.cam.toWorld(...center(m.view.visibleArea(false, false)));
  m.docks.right = 400;
  m.view.onDocksChanged();
  arrive(m.cam);
  const after = m.cam.toWorld(...center(m.view.visibleArea()));
  near(after[0], before[0], 1e-3);
  near(after[1], before[1], 1e-3);
  assert.equal(m.session.dockFramed, false, "the visitor's own view is not re-framed to home");
});

test("flying to a point and framing a box put the target in the visible area and count as the visitor's move", (t) => {
  const m = mount(t);
  m.view.resize();
  m.docks.left = 460;
  m.view.flyToVisible(200, 150, 2);
  arrive(m.cam);
  const [sx, sy] = m.cam.toScreen(200, 150);
  const [ax, ay] = center(m.view.visibleArea());
  near(sx, ax, 1e-3);
  near(sy, ay, 1e-3);
  assert.equal(m.session.userMoved, true);
  const s = m.view.fitBounds(100, 100, 220, 160);
  assert.equal(m.cam.flight.s1, s);
  assert.ok(s <= m.cam.maxScale);
});

test("focusing a state frames the cells it owns; a state with no cells is ignored", (t) => {
  const m = mount(t);
  m.view.resize();
  m.view.focusState(7);
  assert.equal(m.cam.flight, null, "no cells, no flight");
  m.view.focusState(0);
  assert.ok(m.cam.flight, "the owned cells are flown to");
  arrive(m.cam);
  const { landBox } = m.view;
  const [sx, sy] = m.cam.toScreen((landBox.x0 + landBox.x1) / 2, (landBox.y0 + landBox.y1) / 2);
  const [ax, ay] = center(m.view.visibleArea());
  near(sx, ax, 1e-3);
  near(sy, ay, 1e-3);
});
