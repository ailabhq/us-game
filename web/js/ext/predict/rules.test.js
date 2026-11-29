import { test } from "node:test";
import assert from "node:assert/strict";
import { HONOUR_LINE } from "./account.js";
import { columbusExample, renderRules } from "./rules.js";
import { points, wis } from "./scoring.js";
import { createDocument, swapGlobals } from "./testkit.js";

const set = swapGlobals(["document"]);

test("the Columbus example caught the Print and still lost 24 points", () => {
  const ex = columbusExample();
  assert.equal(ex.points, -24);
  assert.ok(ex.mine.low <= ex.print && ex.print <= ex.mine.high, "the range caught the Print");
  assert.equal(ex.mine.median, ex.print, "the median is exact");
  assert.equal(ex.naiveScore, 0);
  assert.ok(Math.abs(ex.myScore - 0.04) < 1e-12);
});

test("the worked example's Scores and Points are the ones scoring.js gives for its Forecast, Naive and Print", () => {
  const ex = columbusExample();
  assert.equal(ex.myScore, wis(ex.mine, ex.print));
  assert.equal(ex.naiveScore, wis(ex.naive, ex.print));
  assert.equal(ex.points, Math.round(points(wis(ex.naive, ex.print), wis(ex.mine, ex.print), ex.scale)));
});

test("the Rules carry the same honour line the sign-up screen shows", () => {
  set("document", createDocument());
  const host = globalThis.document.createElement("div");
  renderRules(host, { onBack() {} });
  assert.ok(host.textContent.includes(HONOUR_LINE));
});

test("the Columbus example shows its loss as 24 under a real minus, in the heading and in the sum", () => {
  set("document", createDocument());
  const host = globalThis.document.createElement("div");
  renderRules(host, { onBack() {} });
  const shown = host.textContent.split("\u221224").length - 1;
  assert.ok(shown >= 2, `the loss reads \u221224 in both places, found ${shown}`);
  assert.ok(!host.textContent.includes("-24"), "no hyphen stands in for the minus");
});
