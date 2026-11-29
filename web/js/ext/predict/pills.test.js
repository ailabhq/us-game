import { test } from "node:test";
import assert from "node:assert/strict";
import { AFTER_PRINT, BEFORE_PRINT, WEEK_PLAYER as P, weekFiles } from "./testkit.js";
import { buildWeek, landedIds } from "./week.js";
import { createPills, POP_MS, tileOf } from "./pills.js";

const week = (now = AFTER_PRINT, meId = P.ada) => buildWeek({ files: weekFiles(), meId, now });

function rig({ reduced = false, start = 1000 } = {}) {
  const overlays = [];
  const draws = { n: 0 };
  const app = {
    registerOverlay: (o) => overlays.push(o),
    requestDraw: () => draws.n++,
    cityById: new Map([["14460", { cell: 7 }], ["99999", {}]]),
    w: {
      grid: { cx: (c) => 100 + c * 10, cy: (c) => 200 + c * 10 },
      raw: { states: [{ fips: "05", abbr: "AR" }, { fips: "39", abbr: "OH" }] },
      stateLabels: [{ state: 1, x: 500, y: 600 }],
    },
  };
  let t = start;
  const pills = createPills(app, { reducedMotion: () => reduced, clock: () => t });
  const ctx = {
    texts: [], fills: [],
    save() {}, restore() {}, beginPath() {}, moveTo() {}, arcTo() {}, closePath() {}, fill() {}, stroke() {}, translate() {}, scale() {}, strokeText() {},
    measureText: (s) => ({ width: s.length * 6 }),
    fillText(s, x, y) { this.texts.push({ s, x, y, color: this.fillStyle, alpha: this.globalAlpha }); },
  };
  const cam = { w: 1440, h: 900, toScreen: (x, y) => [x, y] };
  const paint = () => {
    ctx.texts = [];
    pills.overlay.draw(ctx, cam, app);
    return ctx.texts.map((x) => x.s);
  };
  return { app, pills, ctx, paint, draws, overlay: pills.overlay, overlays, tick: (ms) => (t += ms) };
}

test("no overlay exists until there is a week, and then one is registered above the banners in screen space", () => {
  const r = rig();
  assert.equal(r.overlays.length, 0, "a map with no Turn is untouched");
  r.pills.set(null, []);
  assert.equal(r.overlays.length, 0);
  r.pills.set(week(), []);
  r.pills.set(week(), []);
  assert.equal(r.overlays.length, 1);
  assert.equal(r.overlay.space, "screen");
  assert.ok(r.overlay.z >= 100, "drawn after the city banners");
});

test("a pill is a landed Print on its tile, and none shows before its Release", () => {
  const r = rig();
  r.pills.set(week(BEFORE_PRINT), []);
  assert.equal(r.pills.count, 0);
  assert.deepEqual(r.paint(), []);
  r.pills.set(week(), []);
  assert.equal(r.pills.count, 2, "the two landed Questions; the claims Question is still pending");
  assert.deepEqual(r.paint().sort(), ["$3.000", "$3.900"]);
  const at = Object.fromEntries(r.ctx.texts.map((x) => [x.s, [x.x, x.y]]));
  assert.equal(at["$3.000"][0], 170, "a metro's pill is on its hex");
  assert.equal(at["$3.900"][0], 500, "a state's pill is on its name");
});

test("a place the map does not draw has no pill, and clearing the week clears the pills", () => {
  const r = rig();
  assert.equal(tileOf(r.app, { place: { kind: "metro", id: "99999" } }), null);
  assert.equal(tileOf(r.app, { place: { kind: "metro", id: "nope" } }), null);
  assert.equal(tileOf(r.app, { place: { kind: "state", id: "00", state: "ZZ" } }), null);
  r.pills.set(week(), []);
  r.pills.set(null, []);
  assert.equal(r.pills.count, 0);
  assert.deepEqual(r.paint(), []);
});

test("a Print that arrives pops the viewer's Points coloured by sign for a few seconds, and then only the pill remains", () => {
  const r = rig();
  const w = week();
  r.pills.set(w, ["EIA-BOSTON/2026-12-07", "EIA-OH/2026-12-07"]);
  const first = r.paint();
  assert.ok(first.includes("\u221215 pts") && first.includes("+40 pts"), `got ${first}`);
  const color = (s) => r.ctx.texts.find((x) => x.s === s).color;
  assert.equal(color("+40 pts"), "#6ee08a");
  assert.equal(color("\u221215 pts"), "#ff8b73");
  const n = r.draws.n;
  r.paint();
  assert.ok(r.draws.n > n, "a pop in flight asks for the next frame");
  r.tick(POP_MS + 1);
  assert.deepEqual(r.paint().sort(), ["$3.000", "$3.900"]);
  const settled = r.draws.n;
  r.paint();
  assert.equal(r.draws.n, settled, "nothing asks for a frame once the pop is over: the idle map draws none");
});

test("a pop is on screen from its Print until POP_MS later, on a clock that has been running for a minute", () => {
  const r = rig({ start: 60_000 });
  r.pills.set(week(), ["EIA-OH/2026-12-07"]);
  assert.ok(r.paint().includes("+40 pts"), "drawn when it lands");
  r.tick(POP_MS - 1);
  assert.ok(r.paint().includes("+40 pts"), "and still drawn a frame before the end");
  assert.equal(r.ctx.texts.find((x) => x.s === "+40 pts").alpha < 0.05, true, "faded out by then");
  r.tick(1);
  assert.deepEqual(r.paint(), ["$3.000", "$3.900"], "gone at POP_MS");
});

test("a Print already there when the page opened pops nothing, and neither does a spectator's", () => {
  const r = rig();
  r.pills.set(week(), []);
  assert.deepEqual(r.paint().sort(), ["$3.000", "$3.900"]);
  const s = rig();
  s.pills.set(week(AFTER_PRINT, null), ["EIA-OH/2026-12-07"]);
  assert.deepEqual(s.paint().sort(), ["$3.000", "$3.900"], "no Points of the viewer's to show");
});

test("prefers-reduced-motion keeps the pills and skips the pop and every frame it would ask for", () => {
  const r = rig({ reduced: true });
  const before = r.draws.n;
  r.pills.set(week(), ["EIA-OH/2026-12-07"]);
  assert.deepEqual(r.paint().sort(), ["$3.000", "$3.900"]);
  assert.equal(r.draws.n, before + 1, "just the one frame the new pills need");
  r.paint();
  assert.equal(r.draws.n, before + 1);
});

test("a Scenario in the dock hides the pills, and closing it brings them back", () => {
  const r = rig();
  r.pills.set(week(), []);
  r.pills.suppress(true);
  assert.equal(r.overlay.hidden, true);
  r.pills.suppress(false);
  assert.equal(r.overlay.hidden, false);
  assert.equal(r.paint().length, 2);
});

test("pills off the screen are not drawn", () => {
  const r = rig();
  r.pills.set(week(), []);
  r.overlay.draw(r.ctx, { w: 100, h: 100, toScreen: () => [5000, 5000] }, r.app);
  assert.equal(r.ctx.texts.length, 0);
  assert.equal(landedIds(week()).size, 2);
});
