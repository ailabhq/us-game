import { test } from "node:test";
import assert from "node:assert/strict";
import { bootPage } from "./testkit.js";

const NYC = "35620";
const lastPanel = (made) => made.panels.filter(([kind]) => kind !== "close").at(-1);

test("selecting a city opens its panel, flies to it, announces it, labels the map and tells listeners", async (t) => {
  const { app, page, made } = await bootPage(t);
  const heard = [];
  app.on("select", (s) => heard.push(s));
  app.selectCity(NYC);
  const [kind, id, ctx] = lastPanel(made);
  assert.deepEqual([kind, id], ["city", NYC]);
  assert.equal(ctx.cities, app.data.cities);
  assert.ok(app.cam.flight, "the camera flies to the city");
  t.mock.timers.tick(30);
  assert.ok(page.el("announce").textContent.includes(app.cityById.get(NYC).name), "a screen reader is told");
  assert.ok(page.el("map").getAttribute("aria-label").includes(app.cityById.get(NYC).name));
  assert.deepEqual(heard.map((s) => [s.kind, s.city.id]), [["city", NYC]]);
});

test("selecting the same place again tells listeners nothing new, and clearing tells them null once", async (t) => {
  const { app } = await bootPage(t);
  const heard = [];
  app.on("select", (s) => heard.push(s?.kind ?? null));
  app.selectCity(NYC, { fly: false });
  app.selectCity(NYC, { fly: false });
  app.selectState("TX", { fly: false });
  app.clearSelection();
  app.clearSelection();
  assert.deepEqual(heard, ["city", "state", null]);
});

test("a state selection clears the city, opens the state panel and carries the state's record", async (t) => {
  const { app, made } = await bootPage(t);
  app.selectCity(NYC, { fly: false });
  let selected;
  app.on("select", (s) => (selected = s));
  app.selectState("TX", { fly: false });
  const idx = app.w.raw.states.findIndex((s) => s.abbr === "TX");
  assert.equal(app.state.selectedCity, null);
  assert.equal(app.state.selectedState, idx);
  assert.deepEqual(lastPanel(made).slice(0, 2), ["state", idx]);
  assert.equal(selected.index, idx);
  assert.equal(selected.info.abbr, "TX");
  assert.equal(selected.state, app.data.states[idx], "the state details file's row, when it loaded");
  assert.equal(app.state.selectedCity, null);
});

test("selecting a place that does not exist clears the selection instead", async (t) => {
  const { app } = await bootPage(t);
  app.selectCity(NYC, { fly: false });
  app.selectState("ZZ");
  assert.equal(app.state.selectedCity, null);
  assert.equal(app.state.selectedState, null);
  app.selectState("TX", { fly: false });
  app.selectCity("no-such-city");
  assert.equal(app.state.selectedState, null);
});

test("closing the selection says so only when there was one", async (t) => {
  const { app, page, made } = await bootPage(t);
  app.clearSelection();
  t.mock.timers.tick(30);
  assert.equal(page.el("announce").textContent, "");
  app.selectCity(NYC, { fly: false });
  app.clearSelection();
  t.mock.timers.tick(30);
  assert.notEqual(page.el("announce").textContent, "");
  assert.equal(made.panels.at(-1)[0], "close", "the panel is closed");
});

test("the panel's own buttons select, flying, close, and open the Almanac at Yields", async (t) => {
  const { app, made } = await bootPage(t);
  app.selectCity(NYC, { fly: false });
  const ctx = lastPanel(made)[2];
  ctx.onState(app.w.raw.states.findIndex((s) => s.abbr === "NJ"));
  assert.equal(app.state.selectedState, app.w.raw.states.findIndex((s) => s.abbr === "NJ"));
  assert.ok(app.cam.flight);
  ctx.onCity(app.cityById.get(NYC));
  assert.equal(app.state.selectedCity?.id, NYC);
  ctx.onPedia();
  assert.deepEqual(made.pedia.opened, ["Yields"]);
  ctx.onClose();
  assert.equal(app.state.selectedCity, null);
});

test("a state panel opened while the state details failed to load says so, and asks for the file again", async (t) => {
  const { app, made, loader, page } = await bootPage(t, { loaderOverride: { states: { status: "failed", error: "http_503" } } });
  app.selectState("TX", { fly: false });
  assert.equal(lastPanel(made)[2].statesFailed, true, "the panel can say the details are missing");
  assert.equal(loader.asked.filter((u) => u === "data/states.json").length, 2, "and the file is asked for again at once");
  assert.ok(page.el("toast").textContent.includes("State details"));
});

test("a selection hides the tooltip and writes the link after the debounce", async (t) => {
  const { app, page } = await bootPage(t);
  page.el("tooltip").hidden = false;
  app.selectCity(NYC, { fly: false });
  assert.equal(page.el("tooltip").hidden, true);
  const before = page.history.pushed.length;
  t.mock.timers.tick(350);
  assert.equal(page.history.pushed.length, before + 1);
  assert.ok(page.history.pushed.at(-1)[2].includes(`city=${NYC}`));
});

test("the canvas label names the lens and the selection", async (t) => {
  const { app, page } = await bootPage(t);
  const label = () => page.el("map").getAttribute("aria-label");
  const lens = app.data.lenses.lenses[0];
  app.setLens(lens.id);
  assert.ok(label().includes(lens.name));
  app.selectState("TX", { fly: false });
  assert.ok(label().includes("Texas") || label().includes(app.w.raw.states.find((s) => s.abbr === "TX").name));
  app.setLens(null);
  assert.ok(!label().includes(lens.name));
});
