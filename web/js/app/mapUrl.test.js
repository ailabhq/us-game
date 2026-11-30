import { test } from "node:test";
import assert from "node:assert/strict";
import { stateFromHash } from "./mapUrl.js";
import { bootPage } from "./testkit.js";

const NYC = "35620";
const written = (page) => page.history.pushed.at(-1)?.[2] ?? "";

test("#state= takes a FIPS code with or without its leading zero, a postal code in any case, or a name", async (t) => {
  const { app } = await bootPage(t);
  const index = (abbr) => app.w.raw.states.findIndex((s) => s.abbr === abbr);
  const states = app.data.states;
  assert.equal(stateFromHash(app.w, states, "48"), index("TX"));
  assert.equal(stateFromHash(app.w, states, "6"), index("CA"));
  assert.equal(stateFromHash(app.w, states, "06"), index("CA"));
  assert.equal(stateFromHash(app.w, states, "tx"), index("TX"));
  assert.equal(stateFromHash(app.w, states, " Texas "), index("TX"));
  assert.equal(stateFromHash(app.w, states, "new_york"), index("NY"));
  assert.equal(stateFromHash(app.w, states, "new+york"), index("NY"));
  assert.equal(stateFromHash(app.w, states, "atlantis"), -1);
  assert.equal(stateFromHash(app.w, states, ""), -1);
  assert.equal(stateFromHash(app.w, states, null), -1);
});

test("the names in a link fall back to the world file's when the state details are missing", async (t) => {
  const { app } = await bootPage(t);
  assert.equal(stateFromHash(app.w, null, "texas"), app.w.raw.states.findIndex((s) => s.abbr === "TX"));
});

test("a state link keeps the form it was opened with: #state=tx stays tx when the link is rewritten for the camera", async (t) => {
  const { app, page } = await bootPage(t, { hash: "#state=tx" });
  assert.equal(app.state.selectedState, app.w.raw.states.findIndex((s) => s.abbr === "TX"));
  t.mock.timers.tick(350);
  assert.ok(page.location.hash.includes("state=tx"), "the link keeps the postal code");
  assert.ok(!page.location.hash.includes("state=48"));
});

test("selecting a state in the app writes its FIPS code", async (t) => {
  const { app, page } = await bootPage(t);
  app.selectState("TX", { fly: false });
  t.mock.timers.tick(350);
  assert.ok(written(page).includes("state=48"));
});

test("the link carries the lens, and the camera only once the visitor has moved it", async (t) => {
  const { app, page } = await bootPage(t);
  app.setLens(app.data.lenses.lenses[0].id);
  t.mock.timers.tick(350);
  assert.ok(written(page).includes(`lens=${app.data.lenses.lenses[0].id}`));
  assert.ok(!written(page).includes("at="), "still at home: the link does not pin the camera");
  page.el("map").fire("wheel", { clientX: 800, clientY: 450, deltaY: -100, deltaMode: 0 });
  app.cam.stop();
  t.mock.timers.tick(350);
  assert.ok(written(page).includes("at="));
});

test("going Back to a link with another selection applies it: the selection and the lens follow the hash", async (t) => {
  const { app, page } = await bootPage(t);
  app.selectCity(NYC, { fly: false });
  const lens = app.data.lenses.lenses[1];
  page.location.hash = `#state=tx&lens=${lens.id}`;
  page.win.fire("popstate", {});
  assert.equal(app.state.selectedState, app.w.raw.states.findIndex((s) => s.abbr === "TX"));
  assert.equal(app.state.selectedCity, null);
  assert.equal(app.state.lens, lens);
});

test("a link without a camera sends the camera home, and with one flies to it", async (t) => {
  const { app, page } = await bootPage(t);
  app.flyTo(2000, 1500, 1);
  app.cam.stop();
  t.mock.timers.tick(350);
  assert.ok(page.location.hash.includes("at="), "the camera is in the link");
  page.location.hash = "";
  page.win.fire("popstate", {});
  assert.ok(app.cam.flight, "back to the empty link: fly home");
  app.cam.stop();
  page.location.hash = "#at=1000,800,1";
  page.win.fire("popstate", {});
  assert.deepEqual([app.cam.flight.x1, app.cam.flight.y1], [1000, 800]);
  assert.ok(Math.abs(app.cam.flight.s1 - app.cam.clampScale(app.cam.fitScale * 2)) < 1e-9);
});

test("a link to a city that does not exist, or a state that does not, selects nothing", async (t) => {
  const a = await bootPage(t, { hash: "#city=00000" });
  assert.equal(a.app.state.selectedCity, null);
  assert.equal(a.app.state.selectedState, null);
});
