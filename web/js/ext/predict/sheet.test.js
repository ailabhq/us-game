import { test } from "node:test";
import assert from "node:assert/strict";
import { accountLine, dotLabel, questionCounts, reviewRowHtml, reviewValue, screenFromHash, screenToHash } from "./sheet.js";

const X = "<img src=x onerror=window.__xss=1>";
const question = { id: "EIA-BOSTON/2026-11-30", label: "Gasoline", placeName: "Boston", period: "2026-11-30" };

test("the account line reads and offers what a visitor can do about it, and nothing once the Lock has passed", () => {
  const out = { player: null, signedIn: false };
  const nameless = { player: null, signedIn: true };
  const ada = { player: { name: "Ada" }, signedIn: true };
  const link = { kind: "link", hook: "account-signin", label: "Sign in with GitHub to save" };
  const button = { kind: "button", hook: "account-name", label: "Choose your name" };
  const table = [
    [out, {}, { text: "Not signed in", action: link }],
    [out, { locked: true }, { text: "Not signed in", action: null }],
    [nameless, {}, { text: "Signed in with GitHub", action: button }],
    [nameless, { naming: true }, { text: "Signed in with GitHub", action: null }],
    [nameless, { locked: true }, { text: "Signed in with GitHub", action: null }],
    [ada, {}, { text: "Signed in as Ada", action: null }],
    [ada, { locked: true }, { text: "Signed in as Ada", action: null }],
    [out, { scenario: true }, { text: "Scenario: practice, not counted", action: null }],
    [ada, { scenario: true }, { text: "Scenario: practice, not counted", action: null }],
  ];
  for (const [session, view, want] of table) assert.deepEqual(accountLine(session, view), want, JSON.stringify([session, view]));
});

test("a progress dot's name carries what the visitor holds on the Question", () => {
  assert.equal(dotLabel(0, "Boston", "draft"), "Question 1, Boston: Draft");
  assert.equal(dotLabel(2, "Denver", "skip"), "Question 3, Denver: Skipped");
  assert.equal(dotLabel(3, "Ohio", "saved"), "Question 4, Ohio: Saved");
  assert.equal(dotLabel(4, "Utah", "none"), "Question 5, Utah: Not answered");
});

test("a Review row's value is the Draft, else Skip, else the saved Forecast, else Naive", () => {
  const saved = { low: 3.6, median: 3.7, high: 3.9, version: 2, receipt: "abcd1234" };
  const d = { median: 3.8, low: null, high: null };
  assert.equal(reviewValue({ draft: d, skipped: true, saved, decimals: 3 }), "median 3.800");
  assert.equal(reviewValue({ draft: null, skipped: true, saved, decimals: 3 }), "Saved median 3.700 (3.600 to 3.900) · v2 · receipt abcd…", "a saved Forecast outranks a skip marker from another device");
  assert.equal(reviewValue({ draft: null, skipped: true, saved: undefined, decimals: 3 }), "Skipped → Naive");
  assert.equal(reviewValue({ draft: null, skipped: false, saved, decimals: 3 }), "Saved median 3.700 (3.600 to 3.900) · v2 · receipt abcd…");
  assert.equal(reviewValue({ draft: null, skipped: false, saved: undefined, decimals: 3 }), "Not answered → Naive");
});

test("a Review row never lets a saved Forecast's text become markup", () => {
  const saved = { low: X, median: 3.7, high: 3.9, version: X, receipt: X };
  const value = reviewValue({ draft: null, skipped: false, saved, decimals: 3 });
  assert.ok(value.includes("<img"), "the value text is plain, so the row has to escape it");
  const html = reviewRowHtml(question, 0, "saved", value);
  assert.equal(html.includes("<img"), false, "no element comes out of the value");
  assert.ok(html.includes("&lt;img src=x onerror=window.__xss=1&gt;"));
  assert.equal(reviewRowHtml({ ...question, label: X, placeName: X }, 0, "none", "x").includes("<img"), false);
});

test("a Question counts once: as a Draft if it holds one, even over a saved Forecast, else as saved", () => {
  const model = { questions: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }] };
  const drafts = { ids: () => ["a", "b"] };
  const saved = new Map([["b", {}], ["c", {}], ["z", {}]]);
  assert.deepEqual(questionCounts(model, drafts, saved), { drafts: 2, saved: 1 });
});

test("the sheet's hash value names a Question, Review or Rules, and nothing else", () => {
  assert.equal(screenToHash({ kind: "q", i: 2 }), "3");
  assert.equal(screenToHash({ kind: "locked" }), null);
  assert.deepEqual(screenFromHash("review", 10), { kind: "review" });
  assert.deepEqual(screenFromHash("3", 10), { kind: "q", i: 2 });
  assert.equal(screenFromHash("11", 10), null);
  assert.equal(screenFromHash("x", 10), null);
});
