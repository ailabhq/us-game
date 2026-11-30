import { test } from "node:test";
import assert from "node:assert/strict";
import { BuildMissing } from "./coreFiles.js";
import { showBootError } from "./splash.js";
import { installPage } from "./testkit.js";

test("a build missing its map data says which file and what to run, on the splash", (t) => {
  const page = installPage(t);
  t.mock.method(console, "error", () => {});
  showBootError(new BuildMissing(["world", "nation"]));
  const splash = page.el("loading");
  assert.ok(splash.classes.has("error"));
  assert.ok(splash.textContent.includes("data/world.json") && splash.textContent.includes("data/nation.json"));
  assert.ok(splash.textContent.includes("pipeline"), "it names the command that builds the data");
});

test("any other failure to start says the map could not start, and why", (t) => {
  const page = installPage(t);
  t.mock.method(console, "error", () => {});
  showBootError(new TypeError("w.grid is undefined"));
  const splash = page.el("loading");
  assert.ok(splash.classes.has("error"));
  assert.ok(splash.textContent.includes("w.grid is undefined"));
  assert.ok(!splash.textContent.includes("pipeline"), "not blamed on the build");
});

test("a page with no splash left (already lifted) is not an error of its own", (t) => {
  const page = installPage(t);
  page.doc.getElementById = () => null;
  const log = t.mock.method(console, "error", () => {});
  showBootError(new Error("late"));
  assert.equal(log.mock.callCount(), 1, "the error is still logged");
});
