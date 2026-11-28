import { test } from "node:test";
import assert from "node:assert/strict";
import { atFloor, chartHistory, gestureEnd, gestureMove, gestureStart, layout, sliderBounds, yDomain } from "./chart.js";
import { normalizeTurn } from "./data.js";

function packet(extra = {}) {
  const history = [];
  let day = Date.parse("2024-12-02T00:00:00Z");
  for (let i = 0; i < 60; i++, day += 7 * 86400000) {
    history.push({ period: new Date(day).toISOString().slice(0, 10), value: 3 + (i % 5) * 0.05 });
  }
  return {
    turn: "2026-W49", lock_at: "2026-11-30T05:00:00.000Z", as_of: "2026-11-27T21:00:00.000Z", seed: "x", featured: [], releases: [],
    questions: [{
      id: "EIA-CA/2027-01-25", period: "2027-01-25", scale: 0.1, history,
      series: { id: "EIA-CA", source: "eia", place: { kind: "state", id: "06", name: "California", state: "CA" }, unit: "dollars per gallon", decimals: 3, adjustment: "NSA", cadence: "weekly", week_ends: "Monday" },
      release: { id: "eia-2027-01-26", at: "2027-01-26T15:00:00.000Z" },
      naive: { value: 3.1, period: "2027-01-18", seasonal_year: 2026, years_back: 1 },
      spread: { low: 3.0, median: 3.1, high: 3.25 },
      ...extra,
    }],
  };
}

const question = (extra) => normalizeTurn(packet(extra)).questions[0];

test("the y-domain ignores the Print", () => {
  const plain = question();
  const dom = yDomain(plain);
  assert.ok(dom.hi < 3.5 && dom.lo > 2.8, `history and Baselines only: ${dom.lo}..${dom.hi}`);

  for (const leak of [{ print: { value: 99.9 } }, { print: 0.01 }, { result: { print: 99.9 } }, { printed: 99.9, actual: 99.9 }]) {
    const withPrint = question(leak);
    assert.deepEqual(yDomain(withPrint), dom, `a packet field ${Object.keys(leak)[0]} changes nothing`);
    assert.equal(withPrint.print, undefined, "the Question the sheet reads has no such field");
  }

  const raw = packet();
  raw.questions[0].print = { value: 99.9 };
  const q = normalizeTurn(raw).questions[0];
  assert.deepEqual(Object.keys(q).filter((k) => /print|actual|result/i.test(k)), []);
  assert.deepEqual(yDomain({ ...q, print: 99.9 }), dom, "even a Print put on the Question afterwards stays out");
});

test("the y-domain covers the history, Naive and the Spread band", () => {
  const q = question({ naive: { value: 4.4, period: "2027-01-18", seasonal_year: 2026, years_back: 1 }, spread: { low: 2.4, median: 4.4, high: 4.9 } });
  const dom = yDomain(q);
  assert.ok(dom.lo < 2.4 && dom.hi > 4.9);
  const flat = question({ history: [{ period: "2026-11-23", value: 3.5 }], naive: { value: 3.5, period: "2026-11-23", seasonal_year: 2025, years_back: 1 }, spread: { low: 3.5, median: 3.5, high: 3.5 } });
  const f = yDomain(flat);
  assert.ok(f.hi > f.lo, "a flat Series still has a scale");
});

test("only the last 36 periods are drawn", () => {
  assert.equal(chartHistory(question()).length, 36);
  const L = layout(question());
  assert.ok(L.xAt(35) < L.slot.x0 && L.xAt(0) > L.plot.x0);
});

test("a value maps to the same y and back", () => {
  const q = question();
  const dom = yDomain(q);
  const L = layout(q, dom);
  for (const v of [dom.lo + 0.001, 3.1, dom.hi - 0.001]) assert.ok(Math.abs(L.valueAt(L.yAt(v)) - v) < 1e-9);
  assert.equal(L.valueAt(-1000), dom.hi, "above the plot is the top");
  assert.equal(L.valueAt(1e6), dom.lo);
});

const D = 3;

test("a click sets the median and a drag opens a symmetric range", () => {
  const g = gestureStart(null, { handle: null, value: 3.1 });
  assert.equal(g.mode, "open");
  assert.deepEqual(gestureEnd(g, null, false), { median: 3.1, low: null, high: null });
  assert.deepEqual(gestureMove(g, null, 3.18, D), { median: 3.1, low: 3.02, high: 3.18 });
  assert.deepEqual(gestureMove(g, null, 3.02, D), { median: 3.1, low: 3.02, high: 3.18 }, "dragging down opens the same range");
});

test("dragging below the median moves only low once handles exist", () => {
  const draft = { median: 3.1, low: 3.0, high: 3.3 };
  const g = gestureStart(draft, { handle: null, value: 2.9 });
  assert.equal(g.mode, "side");
  assert.deepEqual(gestureMove(g, draft, 2.85, D), { median: 3.1, low: 2.85, high: 3.3 });
  assert.deepEqual(gestureMove(g, draft, 3.4, D), { median: 3.1, low: 3.0, high: 3.4 }, "above it, only high");
  assert.deepEqual(gestureMove(g, draft, 3.1, D), draft, "on the median, nothing moves");
  assert.deepEqual(gestureEnd(g, draft, true), draft, "a drag that moved sets no median");
  assert.deepEqual(gestureEnd(g, draft, false), { median: 2.9, low: 2.9, high: 3.3 }, "a click still sets the median, and the low follows");
});

test("a handle moves alone and stops at the median", () => {
  const draft = { median: 3.1, low: 3.0, high: 3.3 };
  assert.deepEqual(gestureMove(gestureStart(draft, { handle: "low", value: 3.0 }), draft, 3.5, D), { median: 3.1, low: 3.1, high: 3.3 });
  assert.deepEqual(gestureMove(gestureStart(draft, { handle: "high", value: 3.3 }), draft, 3.05, D), { median: 3.1, low: 3.0, high: 3.1 });
  assert.deepEqual(gestureMove(gestureStart(draft, { handle: "median", value: 3.1 }), draft, 3.4, D), { median: 3.4, low: 3.0, high: 3.4 }, "the median takes the high end along");
  assert.deepEqual(gestureEnd(gestureStart(draft, { handle: "low", value: 3.0 }), draft, false), draft, "a press on a handle is not a click");
});

test("pulling the median dot away before a range exists opens the range around the median", () => {
  const draft = { median: 3.1, low: null, high: null };
  const g = gestureStart(draft, { handle: "median", value: 3.12 });
  assert.equal(g.mode, "open");
  assert.deepEqual(gestureMove(g, draft, 3.2, D), { median: 3.1, low: 3.0, high: 3.2 });
  assert.deepEqual(gestureEnd(g, draft, false), draft, "pressing the dot without moving changes nothing");
});

test("slider handles report the axis, widened for a Draft that lies off it", () => {
  const dom = { lo: 3, hi: 4 };
  assert.deepEqual(sliderBounds(dom, null), { min: 3, max: 4 });
  assert.deepEqual(sliderBounds(dom, { median: 3.5, low: null, high: null }), { min: 3, max: 4 });
  assert.deepEqual(sliderBounds(dom, { median: 3.5, low: 2.5, high: 4.5 }), { min: 2.5, max: 4.5 });
});

function permits(unit = "housing units permitted", { naive = 160, spread = { low: 0, median: 160, high: 565 } } = {}) {
  const raw = packet();
  const history = raw.questions[0].history.map((h, i) => ({ period: h.period.slice(0, 7), value: 20 + (i % 9) * 60 }));
  const unique = [...new Map(history.map((h) => [h.period, h])).values()];
  return normalizeTurn({
    ...raw,
    questions: [{
      ...raw.questions[0], id: "BPS-CO-06075/2027-02", period: "2027-02", scale: 120, history: unique,
      series: { id: "BPS-CO-06075", source: "census_permits", place: { kind: "county", id: "06075", name: "San Francisco County", state: "CA" }, unit, decimals: 0, adjustment: "NSA", cadence: "monthly" },
      naive: { value: naive, period: "2027-01", seasonal_year: 2026, years_back: 1 },
      spread,
    }],
  }).questions[0];
}

test("a Series that cannot be negative keeps its axis at 0 while Naive and the Spread band are not below it", () => {
  const q = permits();
  assert.equal(q.series.nonNegative, true);
  const dom = yDomain(q);
  assert.equal(dom.lo, 0);
  assert.ok(dom.hi > 565);
  assert.deepEqual(dom.ticks.filter((t) => t < 0), []);
  assert.equal(dom.ticks[0], 0);
});

test("the axis always holds Naive and the whole Spread band, so the chart matches the legend", () => {
  const q = permits("housing units permitted", { naive: -107, spread: { low: -441, median: -107, high: 216.5 } });
  assert.equal(q.series.nonNegative, true);
  const dom = yDomain(q);
  const L = layout(q, dom);
  assert.ok(dom.lo < -441, `the band's bottom is on the axis: ${dom.lo}`);
  assert.ok(dom.ticks.some((t) => t < 0), "and the axis labels a value below 0");
  for (const v of [q.naive.value, q.spread.low, q.spread.high]) {
    assert.ok(L.yAt(v) > L.plot.y0 && L.yAt(v) < L.plot.y1, `${v} is drawn where it is, not pinned to an edge`);
  }
  assert.ok(L.yAt(q.spread.low) > L.yAt(q.naive.value) && L.yAt(q.naive.value) > L.yAt(q.spread.high), "in order");
  assert.ok(dom.ticks.every((t) => t >= dom.lo));
});

test("a Naive below 0 alone is enough to open the axis", () => {
  const dom = yDomain(permits("housing units permitted", { naive: -5, spread: { low: -5, median: -5, high: 10 } }));
  assert.ok(dom.lo < -5);
});

test("a non-negative Series that stays well above 0 keeps its padded axis", () => {
  const dom = yDomain(question());
  assert.ok(dom.lo > 2.8 && dom.lo < 3.0, `gas stays near its values: ${dom.lo}`);
});

test("a unit that is not a level can go below 0 and keeps its negative axis", () => {
  const q = permits("change in housing units permitted", { spread: { low: -249, median: 160, high: 565 } });
  assert.equal(q.series.nonNegative, false);
  assert.ok(yDomain(q).lo < -249);
});

test("no unit that names a change is ever floored at 0", () => {
  for (const unit of ["percent change", "change in percent", "change in initial claims", "monthly change in thousands of jobs", "dollars per gallon, change", "net change in housing units permitted"]) {
    const q = permits(unit, { spread: { low: -249, median: 160, high: 565 } });
    assert.equal(q.series.nonNegative, false, unit);
    assert.ok(yDomain(q).lo < -249, unit);
  }
});

test("a gesture that lands below 0 on a Series that can't be negative is held at 0, and on one that can it is left", () => {
  const draft = { median: 40, low: -60, high: 140 };
  assert.deepEqual(atFloor(draft, true), { median: 40, low: 0, high: 140 });
  assert.deepEqual(atFloor({ median: -5, low: null, high: null }, true), { median: 0, low: null, high: null });
  assert.deepEqual(atFloor(draft, false), draft);
  assert.equal(atFloor(null, true), null);
});
