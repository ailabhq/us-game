import { test } from "node:test";
import assert from "node:assert/strict";
import { accountStage } from "./account-line.js";
import { saveBar, saveBarHtml } from "./save-bar.js";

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
