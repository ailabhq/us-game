import { test } from "node:test";
import assert from "node:assert/strict";
import { AFTER_PRINT, BEFORE_PRINT, WEEK_PLAYER as P, weekFiles } from "./testkit.js";
import { buildWeek, changeLines, createWeekData, landedIds, lockName, nextTurnId, pillsOf } from "./week.js";

const week = (over = {}, meId = null, now = AFTER_PRINT) => buildWeek({ files: weekFiles(over), meId, now });
const card = (w, id) => w.questions.find((c) => c.q.id === id);

test("a Turn's dump is named for its Lock and the next Turn follows the ISO week across a year end", () => {
  assert.equal(lockName(Date.parse("2026-12-07T05:00:00.000Z")), "20261207T0500Z");
  assert.equal(nextTurnId("2026-W50"), "2026-W51");
  assert.equal(nextTurnId("2026-W52"), "2026-W53", "2026 has 53 ISO weeks");
  assert.equal(nextTurnId("2026-W53"), "2027-W01");
  assert.equal(nextTurnId("2020-W53"), "2021-W01");
  assert.equal(nextTurnId("2027-W52"), "2028-W01");
});

test("a Question lands only once its Print is settled and the clock has passed its Release", () => {
  const early = week({}, null, BEFORE_PRINT);
  assert.deepEqual(early.questions.map((c) => c.status), ["pending", "pending", "pending"]);
  assert.equal(JSON.stringify(early).includes("3.9"), false, "no Print reaches a model built before the Release");
  assert.equal(early.questions[0].print, null);
  assert.equal(early.questions[0].baselines[0].points, null, "Naive and Spread show no Points before their Print");

  const late = week();
  assert.deepEqual(late.questions.map((c) => c.status), ["landed", "landed", "pending"]);
  assert.equal(card(late, "EIA-BOSTON/2026-12-07").print, 3.0);
  assert.equal(card(late, "DOL-AR/2026-12-05").print, null, "the Release of the claims Question is later, and its scores say pending");
});

test("a Release reads landed when every Question of it has, and pending otherwise", () => {
  const w = week();
  assert.deepEqual(w.releases.map((r) => [r.id, r.state, r.done, r.cards.length]), [["eia-2026-12-08", "landed", 2, 2], ["dol_claims-2026-12-05", "pending", 0, 1]]);
  assert.deepEqual(w.releases.map((r) => r.name), ["EIA gasoline prices", "DOL weekly claims"]);
  const partial = buildWeek({ files: weekFiles(), now: BEFORE_PRINT });
  assert.equal(partial.releases[0].state, "pending");
});

test("a Player with Forecasts in the Turn sees their own Points, ranges caught and a skip read as Naive", () => {
  const w = week({}, P.ada);
  assert.equal(w.summary.spectator, false);
  assert.equal(w.summary.points, 25.5, "the Points of the settled Forecasts, summed from the cards");
  assert.deepEqual([w.summary.caught, w.summary.tried], [1, 2], "Boston's range holds the Print 3.0, Ohio's 3.5-3.7 misses 3.9");
  assert.equal(w.summary.title, "Warlord");
  assert.deepEqual(w.summary.goldenAge, { since: "2026-W48", turns: 3 });
  assert.equal(card(w, "EIA-BOSTON/2026-12-07").mine.forecast.points, -14.5, "a caught Print can still lose Points");
  assert.deepEqual(card(w, "DOL-AR/2026-12-05").mine, { skipped: true }, "pending, and still read as skipped");
});

test("a visitor with no Forecast in the locked Turn is a spectator, signed in or not", () => {
  for (const id of [null, P.cy, "someone-else"]) {
    const w = week({}, id);
    assert.equal(w.summary.spectator, true, String(id));
    assert.equal(w.questions.every((c) => c.mine === null), true, "no 'your range' row on any card");
    assert.equal("points" in w.summary, false, "no personal summary");
  }
});

test("everyone's Forecasts list the Baselines first, then Players by Points, with the model and the rationale", () => {
  const w = week({}, P.ada);
  const c = card(w, "EIA-BOSTON/2026-12-07");
  assert.deepEqual(c.baselines.map((b) => [b.name, b.points]), [["Naive", 0], ["Spread", 50]]);
  assert.deepEqual(c.rows.map((r) => [r.name, r.points]), [["Bot", 60], ["Ada", -14.5]]);
  assert.equal(c.rows[0].rationale, "Gas moves slowly.");
  assert.equal(c.rows[0].model, "claude-opus-5, web search on");
  assert.equal(c.rows[0].kind, "agent");
  assert.equal(c.rows[0].owner, "Ada");
  assert.equal(c.rows[1].me, true);
  const pending = card(w, "DOL-AR/2026-12-05");
  assert.deepEqual(pending.rows.map((r) => [r.name, r.points]), [["Bea", null]], "a pending Question lists Forecasts and no Points");
});

test("a Player the League does not list yet gets a stand-in name, never the id", () => {
  const files = weekFiles();
  files.league = { ...files.league, players: files.league.players.filter((p) => p.id !== P.bea) };
  const w = buildWeek({ files, meId: null, now: AFTER_PRINT });
  assert.equal(card(w, "EIA-OH/2026-12-07").rows.some((r) => r.name === "Player 3333"), true);
});

test("a Void Question shows its reason and no Print and counts apart from the settled", () => {
  const files = weekFiles();
  files.scores.questions[0] = { ...files.scores.questions[0], status: "void", void: "BLS cancelled the Release.", print: undefined };
  const w = buildWeek({ files, meId: P.ada, now: AFTER_PRINT });
  const c = card(w, "EIA-BOSTON/2026-12-07");
  assert.deepEqual([c.status, c.print, c.reason], ["void", null, "BLS cancelled the Release."]);
  assert.deepEqual([w.summary.settled, w.summary.voided, w.summary.total], [1, 1, 3]);
  assert.equal(w.summary.points, 40, "a Void Forecast earns nothing");
});

test("a Question that moved to a later Turn is not listed in this one", () => {
  const files = weekFiles();
  files.scores.questions = files.scores.questions.filter((s) => s.id !== "DOL-AR/2026-12-05");
  const w = buildWeek({ files, meId: null, now: AFTER_PRINT });
  assert.equal(w.questions.length, 2);
  assert.equal(w.releases.length, 1);
});

test("the Print pills are the landed Prints with the viewer's Points, or none for a spectator", () => {
  const mine = pillsOf(week({}, P.ada));
  assert.deepEqual(mine.map((p) => [p.q.id, p.print, p.points]), [["EIA-BOSTON/2026-12-07", 3.0, -14.5], ["EIA-OH/2026-12-07", 3.9, 40]]);
  assert.deepEqual(pillsOf(week()).map((p) => p.points), [null, null]);
  assert.deepEqual(pillsOf(week({}, null, BEFORE_PRINT)), [], "no pill before a Release");
});

test("landedIds tells which Print arrived between two reads", () => {
  const before = landedIds(week({}, null, BEFORE_PRINT));
  const after = landedIds(week());
  assert.deepEqual([...after].filter((id) => !before.has(id)).sort(), ["EIA-BOSTON/2026-12-07", "EIA-OH/2026-12-07"]);
});

test("changes read as lines, the viewer's own first, and a state is named by the caller", () => {
  const byId = new Map([[P.ada, { name: "Ada" }], [P.bea, { name: "Bea" }]]);
  const lines = changeLines({
    titles: [{ player: P.bea, from: "Prince", to: "King" }, { player: P.ada, from: "Warlord", to: "Prince" }],
    governors: [{ state: "OH", player: P.ada, from: P.bea }, { state: "TX", player: null, from: P.bea }],
    golden_ages: { started: [{ player: P.ada, since: "2026-W48" }], ended: [{ player: P.bea, turns: 4 }] },
  }, byId, P.ada, (s) => ({ OH: "Ohio", TX: "Texas" })[s]);
  assert.deepEqual(lines.map((l) => l.text), [
    "You: Warlord \u2192 Prince", "You are now Governor of Ohio", "You are in a Golden age",
    "Bea: Prince \u2192 King", "Texas has no Governor", "Bea's Golden age ended after 4 Turns",
  ]);
  assert.deepEqual(lines.map((l) => l.mine), [true, true, true, false, false, false]);
  assert.deepEqual(changeLines(null, byId, P.ada), []);
});

function fakeFetch(files) {
  const calls = [];
  const fn = async (path) => {
    calls.push(path);
    const hit = Object.entries(files).find(([name]) => path.endsWith(name));
    return hit ? { status: 200, ok: true, json: async () => hit[1] } : { status: 404, ok: false, json: async () => null };
  };
  return { fn, calls };
}

test("a Turn loads from five files and refresh reads only the three that change", async () => {
  const f = weekFiles();
  const { fn, calls } = fakeFetch({
    "turns/2026-W50/packet.json": f.packet, "turns/2026-W50/dump-20261207T0500Z.json": f.dump, "turns/2026-W50/scores.json": f.scores,
    "league.json": f.league, "turns/2026-W50/changes.json": f.changes,
  });
  const data = createWeekData({ fetchFn: fn, root: "data/game/" });
  const files = await data.load("2026-W50");
  assert.equal(files.packet.turn, "2026-W50");
  assert.equal(calls.length, 5);
  calls.length = 0;
  await data.refresh(files);
  assert.deepEqual(calls.sort(), ["data/game/league.json", "data/game/turns/2026-W50/changes.json", "data/game/turns/2026-W50/scores.json"]);
});

test("a polled file that has not changed answers with the object it answered before, and one that changed answers a new one", async () => {
  const f = weekFiles();
  let scores = f.scores;
  const fn = async (url) => {
    const doc = { "turns/2026-W50/packet.json": f.packet, "turns/2026-W50/dump-20261207T0500Z.json": f.dump, "turns/2026-W50/scores.json": scores, "league.json": f.league, "turns/2026-W50/changes.json": f.changes }[url.replace("data/game/", "")];
    return doc === undefined ? { status: 404, ok: false } : { status: 200, ok: true, json: async () => structuredClone(doc) };
  };
  const data = createWeekData({ fetchFn: fn, root: "data/game/" });
  const first = await data.load("2026-W50");
  const again = await data.refresh(first);
  assert.equal(again.scores, first.scores);
  assert.equal(again.league, first.league);
  assert.equal(again.changes, first.changes);
  scores = { ...f.scores, questions: f.scores.questions.map((q) => ({ ...q })) };
  scores.questions[0].print += 0.5;
  const changed = await data.refresh(again);
  assert.notEqual(changed.scores, first.scores);
  assert.equal(changed.league, first.league);
});

test("a Turn with no dump or no scores yet has no Release week", async () => {
  const f = weekFiles();
  const noDump = fakeFetch({ "turns/2026-W50/packet.json": f.packet, "turns/2026-W50/scores.json": f.scores });
  assert.equal(await createWeekData({ fetchFn: noDump.fn }).load("2026-W50"), null);
  const noScores = fakeFetch({ "turns/2026-W50/packet.json": f.packet, "turns/2026-W50/dump-20261207T0500Z.json": f.dump });
  assert.equal(await createWeekData({ fetchFn: noScores.fn }).load("2026-W50"), null);
  assert.equal(await createWeekData({ fetchFn: fakeFetch({}).fn }).load("2026-W50"), null);
});

test("a League or changes file that is missing leaves the week readable", async () => {
  const f = weekFiles();
  const only = fakeFetch({ "turns/2026-W50/packet.json": f.packet, "turns/2026-W50/dump-20261207T0500Z.json": f.dump, "turns/2026-W50/scores.json": f.scores });
  const files = await createWeekData({ fetchFn: only.fn }).load("2026-W50");
  const w = buildWeek({ files, meId: P.ada, now: AFTER_PRINT });
  assert.equal(w.league.players.length, 0);
  assert.deepEqual(w.changes, []);
  assert.equal(w.questions.length, 3);
});
