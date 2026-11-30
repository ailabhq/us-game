import { test } from "node:test";
import assert from "node:assert/strict";
import { pointsNumber, pointsSign, pointsText, resultLine, scoreText, signName, valueText, verdict } from "./results.js";

const gas = { unit: "dollars per gallon", decimals: 3 };
const rate = { unit: "percent", decimals: 1 };
const claims = { unit: "initial claims", decimals: 0 };

test("Points lead the line, signed, whole and with a real minus", () => {
  assert.equal(pointsText(76.4), "+76 pts");
  assert.equal(pointsText(-24.2), "\u221224 pts");
  assert.equal(pointsText(0), "0 pts");
  assert.equal(pointsText(-0.3), "0 pts", "a value that rounds to zero carries no sign");
  assert.equal(pointsText(1234.6), "+1,235 pts");
  assert.deepEqual([76, -24, 0, -0.3].map(pointsSign), [1, -1, 0, 0], "the colour follows the text");
});

test("Points as a number alone round a half away from zero, so a gain and a loss of the same size read alike", () => {
  const read = [97.7778, -697.78, 0, 0.4, -0.4, 14.5, -14.5, 0.5, -0.5, 14249.2, -14249.6].map(pointsNumber);
  assert.deepEqual(read, ["+98", "\u2212698", "0", "0", "0", "+15", "\u221215", "+1", "\u22121", "+14,249", "\u221214,250"]);
  assert.ok(!read.some((t) => t.includes("-")), "the minus is the real one, never a hyphen");
  for (const p of [97.7778, -14.5, 0.4, -0.5, 1234.6]) assert.equal(pointsText(p), `${pointsNumber(p)} pts`, "the line and the bare number are one formatter");
});

test("the sign a hook carries is the sign the Points show", () => {
  assert.deepEqual([76, 0.5, -24, -0.5, 0, 0.4, -0.4].map(signName), ["pos", "pos", "neg", "neg", "zero", "zero", "zero"]);
});

test("a caught Print with negative Points leads with the loss, then says it was caught", () => {
  const line = resultLine({
    series: gas, status: "landed", print: 3.0,
    mine: { forecast: { low: 2.9, median: 3.0, high: 3.1, score: 0.0133, points: -14.5 } },
    naive: { value: 3.0, score: 0 }, spread: { low: 2.9, high: 3.1, points: 0 },
  });
  assert.equal(line, "\u221215 pts \u00b7 Print $3.000; your range 2.900\u20133.100 caught it; Score $0.013 vs Naive $0.000");
  assert.ok(line.startsWith("\u2212"), "the line does not open with 'caught it'");
});

test("a missed Print below the low says which side and keeps the same order", () => {
  const line = resultLine({
    series: gas, status: "landed", print: 2.445,
    mine: { forecast: { low: 2.47, median: 2.5, high: 2.54, score: 0.04, points: 76.4 } },
    naive: { value: 2.56, score: 0.066 }, spread: { low: 2.4, high: 2.7, points: 10 },
  });
  assert.equal(line, "+76 pts \u00b7 Print $2.445; your range 2.470\u20132.540 missed it (Print below your low); Score $0.040 vs Naive $0.066");
});

test("a missed Print above the high, on a rate, reads in points of percent", () => {
  const line = resultLine({
    series: rate, status: "landed", print: 4.9,
    mine: { forecast: { low: 4.1, median: 4.2, high: 4.4, score: 0.3, points: -50 } },
    naive: { value: 4.3, score: 0.4 }, spread: { low: 4.0, high: 4.6, points: 0 },
  });
  assert.equal(line, "\u221250 pts \u00b7 Print 4.9%; your range 4.1\u20134.4 missed it (Print above your high); Score 0.300 pp vs Naive 0.400 pp");
});

test("a Void Question says nobody scores, with the agency's reason, and shows no Print", () => {
  const line = resultLine({ series: claims, status: "void", reason: "DOL did not publish the week.", print: 1 });
  assert.equal(line, "Void \u00b7 nobody scores on it. DOL did not publish the week.");
  assert.equal(resultLine({ series: claims, status: "void" }), "Void \u00b7 nobody scores on it");
  assert.equal(line.includes("Print"), false);
});

test("a Question still waiting names its Release and never a Print", () => {
  const line = resultLine({ series: claims, status: "pending", print: 999, releaseAt: "Fri 11 Dec 08:30 ET" });
  assert.equal(line, "Pending \u00b7 the Print is due Fri 11 Dec 08:30 ET");
  assert.equal(line.includes("999"), false);
});

test("a point Forecast reads as a Forecast, and a skip reads as Naive", () => {
  const point = resultLine({
    series: claims, status: "landed", print: 20104,
    mine: { forecast: { low: 20000, median: 20000, high: 20000, score: 104, points: -17 } },
    naive: { value: 20104, score: 0 }, spread: { low: 19379, high: 21144, points: 0 },
  });
  assert.match(point, /^\u221217 pts \u00b7 Print 20,104; your Forecast 20,000 missed it \(Print above your high\); Score 104\.00 vs Naive 0\.00$/);
  const skipped = resultLine({
    series: gas, status: "landed", print: 3.816, mine: { skipped: true },
    naive: { value: 3.683, score: 0.133 }, spread: { low: 3.5, high: 3.8, points: 77 },
  });
  assert.equal(skipped, "0 pts \u00b7 you skipped it, so it counted as Naive \u00b7 Print $3.816; Naive $3.683, Score $0.133");
});

test("a spectator reads the Baselines and never a 'your range' row", () => {
  const line = resultLine({
    series: gas, status: "landed", print: 3.816, mine: null,
    naive: { value: 3.683, score: 0.133 }, spread: { low: 3.544, median: 3.683, high: 3.8165, points: 76.9 },
  });
  assert.equal(line, "Print $3.816 \u00b7 Naive $3.683 (Score $0.133) \u00b7 Spread 3.544\u20133.817 caught it, +77 pts");
  assert.equal(/your/.test(line), false);
});

test("the ends of the range count as caught", () => {
  assert.equal(verdict({ low: 1, high: 2 }, 1), "caught");
  assert.equal(verdict({ low: 1, high: 2 }, 2), "caught");
  assert.equal(verdict({ low: 1, high: 2 }, 0.99), "below");
  assert.equal(verdict({ low: 1, high: 2 }, 2.01), "above");
});

test("values and Scores keep the Series' unit", () => {
  assert.equal(valueText(gas, 2.445), "$2.445");
  assert.equal(valueText(rate, 4.3), "4.3%");
  assert.equal(valueText(claims, 20104), "20,104");
  assert.equal(scoreText(gas, 0.066), "$0.066");
  assert.equal(scoreText(rate, 0.053), "0.053 pp");
  assert.equal(scoreText(claims, 86.25), "86.25");
});

test("one Point and half a Point read as +1 pts, and a loss of one as −1 pts", () => {
  assert.equal(pointsText(1), "+1 pts");
  assert.equal(pointsText(0.5), "+1 pts", "a half rounds away from zero, like +14.5 and -14.5");
  assert.equal(pointsText(-1), "\u22121 pts");
  assert.equal(pointsText(-0.5), "\u22121 pts");
  assert.deepEqual([1, 0.5, -1, -0.5].map(pointsSign), [1, 1, -1, -1]);
});

test("a range with the same low and median but a wider high reads as a range, and only low = high reads as a Forecast", () => {
  const wide = resultLine({
    series: gas, status: "landed", print: 3.2, mine: { forecast: { low: 3, median: 3, high: 3.4, score: 0.2, points: 5 } },
    naive: { value: 3.1, score: 0.1 }, spread: { low: 3, median: 3.1, high: 3.2, points: 0 },
  });
  assert.match(wide, /your range 3\.000\u20133\.400 caught it/);
  assert.match(wide, /^\+5 pts/);
});

test("a landed Forecast with no Score reads 'No score', with no Points and no Score in it", () => {
  const line = resultLine({
    series: gas, status: "landed", print: 3.0, mine: { forecast: { low: 2.9, median: 3, high: 3.1, score: null, points: null } },
    naive: { value: 3.1, score: 0.1 }, spread: { low: 3, median: 3.1, high: 3.2, points: 0 },
  });
  assert.equal(line, "No score for your Forecast \u00b7 Print $3.000; your range 2.900\u20133.100 caught it");
});
