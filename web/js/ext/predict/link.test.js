import { test } from "node:test";
import assert from "node:assert/strict";
import { linkPath, parseRoute } from "./link.js";

const Q = "EIA-OH/2026-12-07";

test("parseRoute reads the four link shapes and nothing else", () => {
  assert.deepEqual(parseRoute("/t/2026-W50"), { kind: "t", turn: "2026-W50", player: null, question: null });
  assert.deepEqual(parseRoute("/t/2026-W50/"), { kind: "t", turn: "2026-W50", player: null, question: null }, "a trailing slash is the same link");
  assert.deepEqual(parseRoute(`/t/2026-W50/${Q}`), { kind: "t", turn: "2026-W50", player: null, question: Q });
  assert.deepEqual(parseRoute("/r/11111111-aaaa/2026-W50"), { kind: "r", turn: "2026-W50", player: "11111111-aaaa", question: null });
  assert.deepEqual(parseRoute(`/r/11111111-aaaa/2026-W50/${Q}`), { kind: "r", turn: "2026-W50", player: "11111111-aaaa", question: Q });
  assert.deepEqual(parseRoute("/t/2026-W50/DOL-AR/2026-12-05").question, "DOL-AR/2026-12-05", "a weekly period is a day");
  for (const bad of [
    "/", "", null, undefined, "/index.html", "/data/game/current.json", "/t", "/t/", "/t/2026-W5", "/t/2026-W500", "/t/week", "/r", "/r/p1", "/r/p1/", "/r//2026-W50",
    "/r/p 1/2026-W50", "/r/p1/2026-W50/NOPE", "/t/2026-W50/EIA-OH", "/t/2026-W50/EIA-OH/2026", "/t/2026-W50/EIA-OH/2026-12-07/extra", "/x/2026-W50", "/t/2026-W50/%E0%A4%A",
  ]) assert.equal(parseRoute(bad), null, String(bad));
});

test("linkPath writes what parseRoute reads, for every shape", () => {
  const routes = [
    { turn: "2026-W50", player: null, question: null }, { turn: "2026-W50", player: null, question: Q },
    { turn: "2026-W50", player: "11111111-aaaa", question: null }, { turn: "2026-W50", player: "11111111-aaaa", question: Q },
  ];
  for (const r of routes) assert.deepEqual({ ...parseRoute(linkPath(r)), kind: undefined }, { ...r, kind: undefined }, linkPath(r));
  assert.equal(linkPath(routes[3]), `/r/11111111-aaaa/2026-W50/${Q}`);
  assert.equal(linkPath({ turn: "2026-W50" }), "/t/2026-W50");
  assert.equal(linkPath({ turn: "2026-W50", question: "A B/2026-01" }), "/t/2026-W50/A%20B/2026-01", "each segment is encoded");
});

test("a segment is read back decoded, and an encoded slash does not make a player id a path", () => {
  assert.equal(parseRoute("/r/%41da/2026-W50").player, "Ada");
  assert.deepEqual(parseRoute("/t/2026-W50/EIA-OH%2F2026-12-07"), { kind: "t", turn: "2026-W50", player: null, question: Q });
  assert.equal(parseRoute("/r/a%2Fb/2026-W50"), null);
  assert.equal(linkPath({ turn: "2026-W50", player: "a b/c" }), "/r/a%20b%2Fc/2026-W50", "a player id is one encoded segment");
});
