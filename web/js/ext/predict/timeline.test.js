import { test } from "node:test";
import assert from "node:assert/strict";
import { AFTER_PRINT, WEEK_PLAYER as P, weekFiles } from "./testkit.js";
import { cardLine, everyoneHtml, sparkDomain, sparkSvg, weekHtml } from "./timeline.js";
import { buildWeek } from "./week.js";

const week = (meId = P.ada) => buildWeek({ files: weekFiles(), meId, now: AFTER_PRINT });
const boston = (w) => w.questions[0];
const ui = { open: new Set(), rowsShown: new Map(), focus: null, filter: "all", shown: 25 };

test("the Print sets the sparkline's scale only once the card has landed", () => {
  const landed = { ...boston(week()), print: 9 };
  assert.ok(sparkDomain(landed).hi >= 9);
  const pending = { ...landed, status: "pending" };
  assert.ok(sparkDomain(pending).hi < 4, "a Print on a pending card, if one ever reached it, would not move the axis");
  assert.equal(sparkSvg(pending).includes('data-pr="spark-print"'), false);
  assert.equal(sparkSvg(landed).includes('data-pr="spark-print"'), true);
});

test("the sparkline draws the viewer's range only for a viewer who forecast", () => {
  assert.equal(sparkSvg(boston(week(P.ada))).includes("spark-range"), true);
  assert.equal(sparkSvg(boston(week(null))).includes("spark-range"), false);
});

test("a Series that can't be negative keeps its axis at 0 or above", () => {
  const ar = week().questions[2];
  assert.ok(sparkDomain(ar).lo >= 0);
});

test("a card's line is the result line of the model", () => {
  assert.match(cardLine(boston(week(P.ada))), /^\u221215 pts/);
  assert.match(cardLine(week().questions[2]), /^Pending/);
});

test("Everyone's Forecasts page through a long list", () => {
  const c = { ...boston(week()), rows: Array.from({ length: 60 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, kind: "human", low: 1, median: 1, high: 1, points: 60 - i })) };
  const html = everyoneHtml(c, 25);
  assert.equal((html.match(/data-pr="everyone-row"/g) ?? []).length, 2 + 25, "Naive, Spread and one page");
  assert.match(html, /Show 25 more of 35/);
  assert.equal(everyoneHtml(c, 60).includes("everyone-more"), false);
});

test("the screen carries one section per Release and one card per Question", () => {
  const html = weekHtml(week(), ui, { stateName: (s) => s, canPlay: true });
  assert.equal((html.match(/data-pr="release" /g) ?? []).length, 2);
  assert.equal((html.match(/data-pr="card" /g) ?? []).length, 3);
  assert.ok(html.indexOf('data-pr="play-next"') > html.indexOf('data-pr="league"'), "the Play button closes the screen so it can stay at the foot");
});
