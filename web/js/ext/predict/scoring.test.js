import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { forecast, pointForecast, settle, wis } from "./scoring.js";

const FIXTURE = new URL("../../../../tests/fixtures/game/scoring_cases.json", import.meta.url);
const { cases } = JSON.parse(readFileSync(FIXTURE, "utf8"));

const near = (actual, expected, places, what) =>
  assert.ok(Math.abs(actual - expected) < 0.5 * 10 ** -places, `${what}: ${actual} is not ${expected} to ${places} places`);

test("scoring_cases.json has the cases the plan asks for", () => {
  assert.ok(cases.length >= 30);
  assert.ok(cases.some((c) => c.print === null), "Void cases are in the file");
});

test("every shared case scores the same as game/scoring.py", () => {
  for (const c of cases) {
    const r = settle(forecast(c.low, c.median, c.high), pointForecast(c.naive), c.print, c.scale);
    if (c.print === null) {
      assert.equal(r.score, null, `${c.name}: a Void Print has no Score`);
      assert.equal(r.scoreNaive, null, c.name);
      assert.equal(r.points, 0, c.name);
    } else {
      near(r.score, c.score, 9, `${c.name}: score`);
      near(r.scoreNaive, c.score_naive, 9, `${c.name}: naive score`);
      near(r.points, c.points, 6, `${c.name}: points`);
    }
  }
});

test("a point forecast scores its absolute miss", () => {
  for (const [m, y] of [[4.3, 4.3], [4.1, 4.3], [4.5, 4.3], [23000, 23563], [-1, 2.5], [2.511, 2.445]]) {
    near(wis(pointForecast(m), y), Math.abs(y - m), 12, `median ${m}, Print ${y}`);
  }
});

test("copying Naive earns zero Points", () => {
  assert.equal(settle(pointForecast(4.4), pointForecast(4.4), 4.3, 0.15).points, 0);
});

test("a Forecast refuses an unordered or non-finite range", () => {
  for (const [low, median, high] of [[4.4, 4.3, 4.5], [4.1, 4.5, 4.4], [4.5, 4.3, 4.1], [NaN, 4.3, 4.4], [4.1, 4.3, Infinity]]) {
    assert.throws(() => forecast(low, median, high), /low <= median <= high/, `${low}, ${median}, ${high}`);
  }
});
