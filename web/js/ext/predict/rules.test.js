import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { columbusExample, points, renderRules, score } from "./rules.js";
import { createDocument } from "./testkit.js";

const realDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
afterEach(() => {
  if (realDocument) Object.defineProperty(globalThis, "document", realDocument);
  else delete globalThis.document;
});

test("the Columbus example caught the Print and still lost 24 points", () => {
  const ex = columbusExample();
  assert.equal(ex.points, -24);
  assert.ok(ex.mine.low <= ex.print && ex.print <= ex.mine.high, "the range caught the Print");
  assert.equal(ex.mine.median, ex.print, "the median is exact");
  assert.equal(ex.naiveScore, 0);
  assert.ok(Math.abs(ex.myScore - 0.04) < 1e-12);
});

test("the Score and Points follow game/scoring.py", () => {
  assert.ok(Math.abs(score({ low: 4.1, median: 4.2, high: 4.4 }, 4.3) - (2 / 3) * (0.05 + 0.03)) < 1e-12);
  assert.ok(Math.abs(score({ low: 3, median: 3, high: 3 }, 4) - 1) < 1e-12, "equal ends score the plain miss");
  assert.equal(points(0.2, 0.1, 0.1), 100);
});

test("the Rules say Naive and Spread never go below 0 for a Series that can't go negative", () => {
  const doc = createDocument();
  globalThis.document = doc;
  const host = doc.createElement("div");
  renderRules(host, { onBack() {} });
  assert.match(host.textContent, /Naive and Spread never go below 0 for a Series that can't go negative, which is every Series today\./);
});
