import { test } from "node:test";
import assert from "node:assert/strict";
import { accountLine } from "./account-line.js";
import { SCENARIO_LABEL } from "./scenarios.js";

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
