import { test } from "node:test";
import assert from "node:assert/strict";
import { accountLine, dotLabel, questionCounts, reviewRowHtml, reviewValue, screenFromHash, screenToHash } from "./sheet.js";

import { accountStage, saveBar, saveBarHtml } from "./sheet.js";
import { SCENARIO_LABEL } from "./scenarios.js";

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
    [out, { scenario: true }, { text: SCENARIO_LABEL, action: null }],
    [ada, { scenario: true }, { text: SCENARIO_LABEL, action: null }],
  ];
  for (const [session, view, want] of table) assert.deepEqual(accountLine(session, view), want, JSON.stringify([session, view]));
});

const plain = (bar) => bar.message.map((p) => (typeof p === "string" ? p : p.bold)).join("");

test("the save bar reads and offers what the visitor can do next, from the stage and the counts", () => {
  const none = { nDraft: 0, nSaved: 0 };
  const table = [
    ["out", { ...none, nDraft: 3 }, "3 drafts on this device · not saved yet", { kind: "link", hook: "signin", label: "Sign in with GitHub to save" }],
    ["out", none, "0 drafts on this device · not saved yet", { kind: "link", hook: "signin", label: "Sign in with GitHub to save" }],
    ["nameless", { ...none, nDraft: 1 }, "1 draft on this device · not saved yet", { kind: "button", hook: "finish-signup", label: "Choose your name" }],
    ["player", { ...none, nDraft: 3 }, "3 drafts on this device · not saved yet", { kind: "button", hook: "save", label: "Save 3 Forecasts", disabled: false }],
    ["player", { nDraft: 1, nSaved: 0 }, "1 draft on this device · not saved yet", { kind: "button", hook: "save", label: "Save 1 Forecast", disabled: false }],
    ["player", { nDraft: 8, nSaved: 2 }, "2 saved · 8 drafts not saved yet", { kind: "button", hook: "save", label: "Save 8 Forecasts", disabled: false }],
    ["player", { nDraft: 8, nSaved: 2, saving: true }, "2 saved · 8 drafts not saved yet", { kind: "button", hook: "save", label: "Saving…", disabled: true }],
    ["player", none, "Nothing saved yet · answer a Question, then save", null],
    ["player", { nDraft: 0, nSaved: 10 }, "✓ 10 saved on the site", null],
  ];
  for (const [stage, counts, message, action] of table) {
    const bar = saveBar(stage, counts);
    assert.equal(plain(bar), message, JSON.stringify([stage, counts]));
    assert.deepEqual(bar.action, action, JSON.stringify([stage, counts]));
  }
  assert.equal(saveBar("player", { nDraft: 0, nSaved: 10 }).state, "done");
});

test("the save bar has no stage on the name form, after the Lock or in a Scenario", () => {
  const session = (player, signedIn) => ({ player, signedIn });
  const stages = [
    accountStage(session(null, true), { naming: true }),
    accountStage(session(null, false), { locked: true }),
    accountStage(session(null, true), { locked: true }),
    accountStage(session({ name: "Ada" }, true), { scenario: true }),
  ];
  for (const stage of stages) assert.equal(saveBar(stage, { nDraft: 3, nSaved: 0 }), null, stage);
});

test("a save that was refused says how many Forecasts are not saved, and still offers the retry", () => {
  const bar = saveBar("player", { nDraft: 3, nSaved: 7, failed: 2 });
  assert.match(plain(bar), /^2 Forecasts not saved/);
  assert.match(plain(bar), /Drafts are kept/, "the Drafts are said to be safe");
  assert.equal(bar.state, "error");
  assert.equal(bar.action.label, "Save 3 Forecasts");
  assert.match(plain(saveBar("player", { nDraft: 1, nSaved: 0, failed: 1 })), /^1 Forecast not saved/);
});

test("the save bar's markup escapes the sign-in address and carries each stage's hook", () => {
  const href = `/auth/github?return="><img src=x>`;
  const html = saveBarHtml(saveBar("out", { nDraft: 2, nSaved: 0 }), href);
  assert.equal(html.includes("<img"), false);
  assert.ok(html.includes(`href="/auth/github?return=&quot;&gt;&lt;img src=x&gt;"`));
  assert.match(html, /<b>2 drafts<\/b> on this device · not saved yet/);
  assert.match(html, new RegExp(`<a [^>]*data-pr="signin"[^>]*>${saveBar("out", { nDraft: 2, nSaved: 0 }).action.label}</a>`), "the link is the bar's own action");
  assert.match(saveBarHtml(saveBar("nameless", { nDraft: 2, nSaved: 0 }), href), /<button [^>]*data-pr="finish-signup"[^>]*>Choose your name<\/button>/);
  assert.match(saveBarHtml(saveBar("player", { nDraft: 2, nSaved: 0 }), href), /<button [^>]*data-pr="save"[^>]*>Save 2 Forecasts<\/button>/);
  assert.match(saveBarHtml(saveBar("player", { nDraft: 2, nSaved: 0, saving: true }), href), /<button [^>]*data-pr="save" disabled>Saving…<\/button>/);
  assert.equal(saveBarHtml(saveBar("player", { nDraft: 0, nSaved: 10 }), href).includes("<button"), false, "done offers nothing to press");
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

test("a Draft over a saved Forecast counts as a Draft and the Forecast still counts as saved; ids off the Turn count for neither", () => {
  const model = { questions: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }] };
  const drafts = { ids: () => ["a", "b", "y"] };
  const saved = new Map([["b", {}], ["c", {}], ["z", {}]]);
  assert.deepEqual(questionCounts(model, drafts, saved), { drafts: 2, saved: 2 });
});

test("the sheet's hash value names a Question, Review or Rules, and nothing else", () => {
  assert.equal(screenToHash({ kind: "q", i: 2 }), "3");
  assert.equal(screenToHash({ kind: "locked" }), null);
  assert.deepEqual(screenFromHash("review", 10), { kind: "review" });
  assert.deepEqual(screenFromHash("3", 10), { kind: "q", i: 2 });
  assert.equal(screenFromHash("11", 10), null);
  assert.equal(screenFromHash("x", 10), null);
});
