import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { columbusExample, renderRules } from "./rules.js";
import { points, wis } from "./scoring.js";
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

test("the worked example's Scores and Points come from scoring.js, and rules.js has no scoring arithmetic of its own", () => {
  const ex = columbusExample();
  assert.equal(ex.myScore, wis(ex.mine, ex.print));
  assert.equal(ex.naiveScore, wis(ex.naive, ex.print));
  assert.equal(ex.points, Math.round(points(wis(ex.naive, ex.print), wis(ex.mine, ex.print), ex.scale)));
  const source = readFileSync(new URL("./rules.js", import.meta.url), "utf8");
  assert.match(source, /from "\.\/scoring\.js"/);
  assert.doesNotMatch(source, /Math\.(abs|max|min)\(|\b2 \/ 3\b|\b0\.1 \*|\b100 \*/, "no copy of the Score or Points formula");
});

test("the Rules say Naive and Spread never go below 0 for a Series that can't go negative", () => {
  const doc = createDocument();
  globalThis.document = doc;
  const host = doc.createElement("div");
  renderRules(host, { onBack() {} });
  assert.match(host.textContent, /Naive and Spread never go below 0 for a Series that can't go negative, which is every Series today\./);
});
