import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chartHistory, layout } from "./chart.js";
import { normalizeScenario, normalizeTurn } from "./data.js";

const KANSAS = normalizeScenario(JSON.parse(readFileSync(new URL("../../../data/game/scenarios/lockdown-claims-2020.json", import.meta.url), "utf8"))).model.questions[0];

function weekly(period) {
  const history = [];
  for (let day = Date.parse("2024-12-02T00:00:00Z"), i = 0; i < 60; i++, day += 7 * 86400000) {
    history.push({ period: new Date(day).toISOString().slice(0, 10), value: 3 + (i % 5) * 0.05 });
  }
  return normalizeTurn({
    turn: "2026-W05", lock_at: "2026-02-02T05:00:00.000Z", as_of: "2026-01-30T21:00:00.000Z",
    questions: [{
      id: `EIA-CA/${period}`, period, scale: 0.1, history,
      series: { id: "EIA-CA", source: "eia", source_name: "EIA gasoline prices", label: "Regular gasoline price", non_negative: true, place: { kind: "state", id: "06", name: "California", state: "CA" }, unit: "dollars per gallon", decimals: 3, adjustment: "NSA", cadence: "weekly" },
      release: { id: "eia-1", at: "2026-01-27T15:00:00.000Z" },
      naive: { value: 3.1, period: "2026-01-19", seasonal_year: 2025, years_back: 1 },
      spread: { low: 3.0, median: 3.1, high: 3.25 },
    }],
  }).questions[0];
}

test("a stretch the history never printed is drawn as time, not squeezed to one step", () => {
  const hist = chartHistory(KANSAS);
  const L = layout(KANSAS);
  const gaps = hist.map((_, i) => i).filter((i) => i < hist.length - 1 && L.gapAfter(i));
  assert.equal(gaps.length, 2, "Kansas 2019 skips 23 Feb to 9 Mar and 23 Mar to 12 Oct");
  const [short, long] = gaps.map((i) => L.xAt(i + 1) - L.xAt(i));
  assert.ok(Math.abs(short / L.stepX - 2) < 1e-9, "two weeks apart is two steps");
  assert.ok(Math.abs(long / L.stepX - 29) < 1e-9, "29 weeks apart is 29 steps");
  const regular = hist.findIndex((_, i) => !L.gapAfter(i) && i > gaps[1]);
  assert.ok(Math.abs(L.xAt(regular + 1) - L.xAt(regular) - L.stepX) < 1e-9, "a week with no gap is one step");
  assert.ok(L.xAt(0) > L.plot.x0 && L.xAt(hist.length - 1) < L.slot.x0, "every point is inside the plot, left of the slot");
  assert.ok(L.slot.x1 - L.slot.x0 > 5 * L.stepX, "the slot keeps its width");
});

test("the slot starts where the asked period falls, so a week the Lock never saw leaves a gap before it", () => {
  const L = layout(KANSAS);
  const hist = chartHistory(KANSAS);
  assert.equal(hist.at(-1).period, "2020-03-07");
  assert.ok(Math.abs(L.slot.x0 - (L.xAt(hist.length - 1) + 1.5 * L.stepX)) < 1e-9, "21 Mar is two weeks after 7 Mar");
});

test("a history whose last Print is the period before the asked one lays out exactly as before", () => {
  const q = weekly("2026-01-26");
  const L = layout(q);
  const step = (L.plot.x1 - L.plot.x0) / 42;
  assert.ok(Math.abs(L.stepX - step) < 1e-9);
  assert.ok(Math.abs(L.xAt(35) - (L.plot.x0 + 35.5 * step)) < 1e-9, "the last point is half a step before the slot");
  assert.ok(Math.abs(L.slot.x0 - (L.plot.x0 + 36 * step)) < 1e-9);
  assert.equal(chartHistory(q).some((_, i) => L.gapAfter(i)), false);
});

test("a live Question asked two periods past its last Print, as a claims week whose predecessor has not printed, leaves one step before the slot and a wider axis", () => {
  const q = weekly("2026-02-02"); // history ends 2026-01-19, so the week of 26 Jan never printed
  const L = layout(q);
  const last = chartHistory(q).length - 1;
  assert.equal(chartHistory(q).some((_, i) => L.gapAfter(i)), false, "no gap inside the history");
  assert.ok(Math.abs(L.stepX - (L.plot.x1 - L.plot.x0) / 43) < 1e-9, "the axis is 37 steps of history and the 6 of the slot, where a history ending right before the slot has 36 and 6");
  assert.ok(Math.abs(L.slot.x0 - (L.xAt(last) + 1.5 * L.stepX)) < 1e-9, "the last point is a step and a half before the slot");
  assert.ok(Math.abs(L.xAt(0) - (L.plot.x0 + 0.5 * L.stepX)) < 1e-9);
});
