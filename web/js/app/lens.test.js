import { test } from "node:test";
import assert from "node:assert/strict";
import { bootPage } from "./testkit.js";

const NYC = "35620";

test("setting a lens recolours the map, redraws the dock, tells listeners once, and setting the same lens again tells no one", async (t) => {
  const { app, made } = await bootPage(t);
  const heard = [];
  app.on("lens", (l) => heard.push(l?.id ?? null));
  const lens = app.data.lenses.lenses[0];
  const terrain = app.w.rgb;
  app.setLens(lens.id);
  assert.equal(app.state.lens, lens);
  assert.notEqual(app.w.rgb, terrain, "the cell colours were rebuilt for the lens");
  assert.deepEqual(made.dock.rendered.at(-1), [lens.id, null]);
  app.setLens(lens);
  app.setLens(null);
  assert.deepEqual(heard, [lens.id, null]);
  assert.equal(app.state.lens, null);
});

test("a lens change redraws the static map and rebuilds the minimap once however many changes land in a frame", async (t) => {
  const { app, page, made, paint } = await bootPage(t);
  page.frames.run(16);
  const rendered = paint.static.length;
  const rebuilds = made.minimap.rebuilds;
  app.setLens(app.data.lenses.lenses[0].id);
  app.setLens(app.data.lenses.lenses[1].id);
  page.frames.run(32);
  assert.equal(paint.static.length, rendered + 1, "one new render, drawn with the second lens");
  assert.equal(paint.static.at(-1).lens, app.data.lenses.lenses[1].id);
  assert.equal(made.minimap.rebuilds, rebuilds + 1);
});

test("a band dims the cells outside it, belongs to the lens, and is dropped with it", async (t) => {
  const { app, page, paint } = await bootPage(t);
  app.setBand([0.2, 0.4]);
  assert.equal(app.state.band, null, "no lens, no band");
  app.setLens(app.data.lenses.lenses[0].id);
  page.frames.run(16);
  const rendered = paint.static.length;
  app.setBand([0.2, 0.4]);
  assert.deepEqual(app.state.band, [0.2, 0.4]);
  assert.ok(app.w.dim, "cells outside the band are dimmed");
  page.frames.run(32);
  assert.equal(paint.static.length, rendered + 1, "the band is part of the cache key");
  app.setLens(null);
  assert.equal(app.state.band, null);
  assert.equal(app.w.dim, null);
});

test("a lens picked from the dock or by id takes a quick slot, and a mode's own lens does not", async (t) => {
  const { app, made } = await bootPage(t);
  const [a, b] = app.data.lenses.lenses;
  app.setLens(a.id);
  assert.deepEqual(made.dock.remembered, [a.id]);
  app.registerMode("advisor", { enter() {} });
  app.setMode("advisor");
  app.setLens(b);
  assert.equal(app.state.lens, b);
  assert.deepEqual(made.dock.remembered, [a.id], "an advisor colouring the map keeps its lens out of the quick slots");
  made.dock.opts.onPick(a);
  assert.equal(app.state.lens, a, "the dock's own picker goes through the same path");
});

test("an extension registers a lens: it joins the picker and the groups, a same-id lens replaces the old, a bad one is refused", async (t) => {
  const { app, made } = await bootPage(t);
  const base = app.data.lenses.lenses[0];
  const mine = { ...base, id: "mine", name: "Mine", group: undefined };
  app.registerLens(mine, { group: { id: "extras", name: "Extras" } });
  assert.ok(app.lensById.has("mine"));
  assert.ok(app.data.lenses.groups.some((g) => g.id === "extras"));
  assert.deepEqual(made.dock.added.at(-1), "mine");
  const again = { ...mine, name: "Mine v2" };
  app.registerLens(again);
  assert.equal(app.data.lenses.lenses.filter((l) => l.id === "mine").length, 1);
  assert.equal(app.lensById.get("mine").name, "Mine v2");
  assert.throws(() => app.registerLens({ id: "bad" }), /registerLens/);
  assert.throws(() => app.registerLens({ ...mine, id: "short", values: [1, 2] }), /registerLens/);
});

test("re-registering the lens on screen swaps it in, redraws and tells listeners", async (t) => {
  const { app, page, paint } = await bootPage(t);
  const base = app.data.lenses.lenses[0];
  const mine = { ...base, id: "live", name: "Live" };
  app.registerLens(mine);
  app.setLens("live");
  page.frames.run(16);
  const rendered = paint.static.length;
  const heard = [];
  app.on("lens", (l) => heard.push(l));
  const next = { ...mine, name: "Live 2" };
  app.registerLens(next);
  assert.equal(app.state.lens, next);
  assert.deepEqual(heard, [next]);
  page.frames.run(32);
  assert.equal(paint.static.length, rendered + 1);
});

test("a city selected before a lens change stays selected", async (t) => {
  const { app } = await bootPage(t);
  app.selectCity(NYC, { fly: false });
  app.setLens(app.data.lenses.lenses[0].id);
  assert.equal(app.state.selectedCity?.id, NYC);
});
