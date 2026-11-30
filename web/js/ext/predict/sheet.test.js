import { test } from "node:test";
import assert from "node:assert/strict";
import { dotLabel, screenFromHash, screenToHash } from "./sheet.js";

test("a progress dot's name carries what the visitor holds on the Question", () => {
  assert.equal(dotLabel(0, "Boston", "draft"), "Question 1, Boston: Draft");
  assert.equal(dotLabel(2, "Denver", "skip"), "Question 3, Denver: Skipped");
  assert.equal(dotLabel(3, "Ohio", "saved"), "Question 4, Ohio: Saved");
  assert.equal(dotLabel(4, "Utah", "none"), "Question 5, Utah: Not answered");
});

test("the sheet's hash value names a Question, Review or Rules, and nothing else", () => {
  assert.equal(screenToHash({ kind: "q", i: 2 }), "3");
  assert.equal(screenToHash({ kind: "locked" }), null);
  assert.deepEqual(screenFromHash("review", 10), { kind: "review" });
  assert.deepEqual(screenFromHash("3", 10), { kind: "q", i: 2 });
  assert.equal(screenFromHash("11", 10), null);
  assert.equal(screenFromHash("x", 10), null);
});
