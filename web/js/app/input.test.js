import { test } from "node:test";
import assert from "node:assert/strict";
import { bootPage, cityXY, key, keyUp, tap } from "./testkit.js";

const DOUBLE_MS = 260;
const NYC = "35620";

test("a tap on a city selects it once the double-tap window has passed, and not before", async (t) => {
  const { app, page, made } = await bootPage(t);
  const [x, y] = cityXY(app, NYC);
  tap(page, x, y);
  t.mock.timers.tick(DOUBLE_MS - 1);
  assert.equal(app.state.selectedCity, null, "a second tap could still turn this into a zoom");
  t.mock.timers.tick(1);
  assert.equal(app.state.selectedCity?.id, NYC);
  assert.deepEqual(made.panels.at(-1).slice(0, 2), ["city", NYC], "the city's panel opens");
});

test("a double tap zooms in on the point and never selects", async (t) => {
  const { app, page } = await bootPage(t);
  const [x, y] = cityXY(app, NYC);
  const before = app.cam.scale;
  tap(page, x, y);
  tap(page, x + 2, y + 1);
  t.mock.timers.tick(DOUBLE_MS * 2);
  assert.ok(app.cam.zoomTarget.scale > before * 1.9, "zoomed in about twice");
  assert.equal(app.state.selectedCity, null);
  assert.equal(app.state.selectedState, null);
});

test("a tap on land with no city selects the state; on a phone it also brings the state into view", async (t) => {
  const { app, page } = await bootPage(t, { mobile: true, width: 390, height: 844 });
  const cell = app.w.raw.owner.findIndex((o, i) => o === app.w.raw.states.findIndex((s) => s.abbr === "KS") && !app.w.cityByCell.has(i));
  const [x, y] = app.cam.toScreen(app.w.grid.cx(cell), app.w.grid.cy(cell));
  tap(page, x, y, { pointerType: "touch" });
  t.mock.timers.tick(DOUBLE_MS);
  assert.equal(app.state.selectedState, app.w.raw.states.findIndex((s) => s.abbr === "KS"));
  assert.ok(app.cam.flight, "the camera flies so the bottom sheet does not hide the state");
});

test("a tap on open water clears the selection", async (t) => {
  const { app, page } = await bootPage(t);
  app.selectCity(NYC, { fly: false });
  const water = app.w.raw.owner.findIndex((o) => o < 0);
  const [x, y] = app.cam.toScreen(app.w.grid.cx(water), app.w.grid.cy(water));
  tap(page, x, y);
  t.mock.timers.tick(DOUBLE_MS);
  assert.equal(app.state.selectedCity, null);
});

test("an extension that answers true to mapclick takes the tap, and is told what was hit", async (t) => {
  const { app, page } = await bootPage(t);
  const heard = [];
  app.on("mapclick", (ev) => (heard.push(ev), true));
  const [x, y] = cityXY(app, NYC);
  tap(page, x, y);
  t.mock.timers.tick(DOUBLE_MS);
  assert.equal(app.state.selectedCity, null, "consumed: the map selects nothing");
  assert.equal(heard.length, 1);
  assert.equal(heard[0].city.id, NYC);
  assert.deepEqual([heard[0].x, heard[0].y], [x, y]);
  assert.equal(heard[0].pointerType, "mouse");
});

test("a static layer's click goes before mapclick, except while a mode owns the clicks", async (t) => {
  const { app, page } = await bootPage(t);
  const order = [];
  app.registerStaticLayer({ id: "sites", z: 65, draw() {}, hit: () => "site", click: (item) => (order.push(`layer:${item}`), true) });
  app.on("mapclick", () => (order.push("mapclick"), false));
  const [x, y] = cityXY(app, NYC);
  tap(page, x, y);
  t.mock.timers.tick(DOUBLE_MS);
  assert.deepEqual(order, ["layer:site"], "the layer took it");
  order.length = 0;
  app.registerMode("tour", { enter() {} });
  app.setMode("tour");
  t.mock.timers.tick(1000);
  tap(page, x + 40, y + 40);
  t.mock.timers.tick(DOUBLE_MS);
  assert.deepEqual(order, ["mapclick", "layer:site"], "in a mode, the mode's handlers go first");
});

test("a layer whose click throws does not break the tap", async (t) => {
  const { app, page } = await bootPage(t);
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  app.registerStaticLayer({ id: "bad", z: 65, draw() {}, hit: () => "x", click() { throw new Error("boom"); } });
  const [x, y] = cityXY(app, NYC);
  tap(page, x, y);
  t.mock.timers.tick(DOUBLE_MS);
  assert.equal(app.state.selectedCity?.id, NYC, "the tap still reaches the map");
});

test("dragging pans the map and is not a tap; the link and the refit stop following home", async (t) => {
  const { app, page } = await bootPage(t);
  const canvas = page.el("map");
  const x0 = app.cam.x;
  canvas.fire("pointerdown", { pointerId: 1, clientX: 800, clientY: 450, pointerType: "mouse" });
  canvas.fire("pointermove", { pointerId: 1, clientX: 760, clientY: 450, pointerType: "mouse" });
  assert.ok(canvas.classes.has("dragging"));
  canvas.fire("pointerup", { pointerId: 1, clientX: 760, clientY: 450, pointerType: "mouse" });
  t.mock.timers.tick(DOUBLE_MS);
  assert.ok(app.cam.x > x0, "dragging left moves the view right");
  assert.equal(canvas.classes.has("dragging"), false);
  assert.equal(app.state.selectedState, null, "a drag selects nothing");
});

test("two fingers zoom about their midpoint and are never a tap", async (t) => {
  const { app, page } = await bootPage(t);
  const canvas = page.el("map");
  const before = app.cam.scale;
  canvas.fire("pointerdown", { pointerId: 1, clientX: 700, clientY: 450, pointerType: "touch" });
  canvas.fire("pointerdown", { pointerId: 2, clientX: 900, clientY: 450, pointerType: "touch" });
  canvas.fire("pointermove", { pointerId: 2, clientX: 1100, clientY: 450, pointerType: "touch" });
  assert.ok(app.cam.scale > before, "fingers moving apart zoom in");
  canvas.fire("pointerup", { pointerId: 2, clientX: 1100, clientY: 450, pointerType: "touch" });
  canvas.fire("pointerup", { pointerId: 1, clientX: 700, clientY: 450, pointerType: "touch" });
  t.mock.timers.tick(DOUBLE_MS);
  assert.equal(app.state.selectedState, null);
  assert.equal(app.state.selectedCity, null);
});

test("the wheel zooms about the pointer, in lines and pages as well as pixels, and stops the page scrolling", async (t) => {
  const { app, page } = await bootPage(t);
  const canvas = page.el("map");
  const base = app.cam.scale;
  const e = canvas.fire("wheel", { clientX: 800, clientY: 450, deltaY: -100, deltaMode: 0 });
  assert.equal(e.defaultPrevented, true);
  const px = app.cam.zoomTarget.scale;
  assert.ok(px > base, "scrolling up zooms in");
  app.cam.stop();
  canvas.fire("wheel", { clientX: 800, clientY: 450, deltaY: -100 / 30, deltaMode: 1 });
  assert.ok(Math.abs(app.cam.zoomTarget.scale - px) < 1e-9, "a line counts as 30 px");
  app.cam.stop();
  canvas.fire("wheel", { clientX: 800, clientY: 450, deltaY: 100000, deltaMode: 0 });
  assert.ok(app.cam.zoomTarget.scale > base * Math.exp(-0.0022 * 300) - 1e-9, "one notch never zooms by more than the clamp");
});

test("the pointer over a city tells hover listeners which city, and leaving the map says nothing is under it", async (t) => {
  const { app, page } = await bootPage(t);
  const heard = [];
  app.on("hover", (h) => heard.push(h));
  const [x, y] = cityXY(app, NYC);
  page.el("map").fire("pointermove", { pointerId: 9, clientX: x, clientY: y, pointerType: "mouse" });
  assert.equal(heard.at(-1).city.id, NYC);
  assert.equal(app.state.hoverCell, app.cityById.get(NYC).cell);
  page.el("map").fire("pointerleave", {});
  assert.equal(heard.at(-1).cell, -1);
  assert.equal(app.state.hoverCell, -1);
});

test("held arrows and WASD pan the map smoothly and stop when released, when the window loses focus, or at once on opposite keys", async (t) => {
  const { app, page } = await bootPage(t);
  const e = key(page, "ArrowLeft");
  assert.equal(e.defaultPrevented, true);
  assert.equal(app.cam.pan.x, -750);
  key(page, "d");
  assert.equal(app.cam.pan.x, 0, "left and right cancel");
  keyUp(page, "ArrowLeft");
  assert.equal(app.cam.pan.x, 750);
  page.win.fire("blur", {});
  assert.deepEqual([app.cam.pan.x, app.cam.pan.y], [0, 0]);
});

test("keys typed into a field, or with Ctrl, Alt or Cmd held, are left to the page", async (t) => {
  const { app, page } = await bootPage(t);
  const field = page.el("field");
  field.tagName = "INPUT";
  const e = page.win.fire("keydown", { key: "l", target: field, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false });
  assert.equal(app.state.lens, null);
  assert.equal(e.defaultPrevented, false);
  key(page, "l", { ctrlKey: true });
  key(page, "r", { metaKey: true });
  assert.equal(app.state.lens, null);
  key(page, "ArrowLeft", { altKey: true });
  assert.equal(app.cam.pan.x, 0);
});

test("L steps through terrain and every lens, Shift+L back; R toggles the resources layer; + and - zoom", async (t) => {
  const { app, page } = await bootPage(t);
  const lenses = app.data.lenses.lenses;
  key(page, "l");
  assert.equal(app.state.lens, lenses[0]);
  key(page, "l", { shiftKey: true });
  assert.equal(app.state.lens, null);
  key(page, "L", { shiftKey: true });
  assert.equal(app.state.lens, lenses.at(-1), "Shift+L from terrain wraps to the last lens");
  const resources = app.state.showResources;
  key(page, "r");
  assert.equal(app.state.showResources, !resources);
  const s = app.cam.scale;
  key(page, "+");
  assert.ok(Math.abs(app.cam.zoomTarget.scale / s - 1.5) < 1e-9);
  app.cam.stop();
  key(page, "-");
  assert.ok(Math.abs(app.cam.zoomTarget.scale / s - 1 / 1.5) < 1e-9);
});

test("R with no resources layer asks for it again instead, and L with no lenses does too", async (t) => {
  const { app, page } = await bootPage(t, { loaderOverride: { resources: { status: "failed", error: "network" }, lenses: { status: "failed", error: "network" } } });
  key(page, "r");
  assert.ok(page.el("toast").textContent.includes("Resources"), "the toast names the file it is asking for again");
  key(page, "l");
  assert.ok(page.el("toast").textContent.includes("Lenses"));
  assert.equal(app.state.showResources, false);
});

test("/ and Ctrl K focus the search, ? toggles help, and while help is open the other keys wait", async (t) => {
  const { app, page, made } = await bootPage(t);
  const slash = key(page, "/");
  assert.equal(slash.defaultPrevented, true);
  assert.equal(made.search.focused, 1);
  key(page, "k", { ctrlKey: true });
  assert.equal(made.search.focused, 2);
  key(page, "?");
  assert.equal(made.help.isOpen, true);
  key(page, "k", { ctrlKey: true });
  assert.equal(made.search.focused, 2, "Ctrl K does not open the search behind help");
  key(page, "l");
  assert.equal(app.state.lens, null, "other keys wait while help is open");
  key(page, "?");
  assert.equal(made.help.isOpen, false);
});

test("Escape closes the topmost thing first: help, search, share, a report, the lens picker, layer switches, the Almanac, a mode, then the selection", async (t) => {
  const { app, page, made } = await bootPage(t);
  app.selectCity(NYC, { fly: false });
  app.registerMode("tour", { enter() {} });
  app.setMode("tour");
  made.pedia.isOpen = true;
  made.toggles.isOpen = true;
  made.dock.pickerOpen = true;
  made.reports.isOpen = true;
  made.share.isOpen = true;
  made.search.isOpen = true;
  made.help.isOpen = true;
  const closed = [];
  for (const [name, thing] of [["help", made.help], ["search", made.search], ["share", made.share], ["reports", made.reports], ["pedia", made.pedia]]) {
    thing.close = () => ((thing.isOpen = false), closed.push(name));
  }
  made.dock.closePicker = () => ((made.dock.pickerOpen = false), closed.push("picker"));
  made.toggles.close = () => ((made.toggles.isOpen = false), closed.push("toggles"));
  for (let i = 0; i < 7; i++) key(page, "Escape");
  assert.deepEqual(closed, ["help", "search", "share", "reports", "picker", "toggles", "pedia"]);
  assert.equal(app.mode, "tour");
  key(page, "Escape");
  assert.equal(app.mode, null, "the mode goes before the selection");
  assert.equal(app.state.selectedCity?.id, NYC);
  let escapes = 0;
  const off = app.on("escape", () => (escapes++, true));
  key(page, "Escape");
  assert.equal(escapes, 1);
  assert.equal(app.state.selectedCity?.id, NYC, "an extension took it");
  off();
  key(page, "Escape");
  assert.equal(app.state.selectedCity, null);
});

test("resizing the window refits the map until the visitor moves it, and a tab coming back refits too", async (t) => {
  const { app, page } = await bootPage(t);
  const home = app.cam.scale;
  globalThis.innerWidth = 1200;
  page.win.fire("resize", {});
  assert.equal(app.cam.w, 1200);
  assert.notEqual(app.cam.scale, home);
  globalThis.innerWidth = 1000;
  page.doc.hidden = false;
  page.doc.fire("visibilitychange", {});
  assert.equal(app.cam.w, 1000);
});
