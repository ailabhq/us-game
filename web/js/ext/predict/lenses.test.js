import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { AFTER_PRINT, createDocument, WEEK_PLAYER as P, weekFiles } from "./testkit.js";
import { buildWeek } from "./week.js";

globalThis.Path2D ??= class { moveTo() {} lineTo() {} };
import {
  createLenses, filterHtml, governedStates, GOVERNORS_ID, governorsLens, governorTally, outlinePath, recordLens, RECORD_ID, recordRows, recordValues, TOP,
} from "./lenses.js";

// A 3x3 map: cells 0-3 are Ohio (state 0), cells 4-7 are Pennsylvania (state 1) and cell 8 is water.
const OWNER = [0, 0, 0, 0, 1, 1, 1, 1, -1];
function fakeApp({ lens = null } = {}) {
  const calls = { lens: [], overlays: [], draws: 0 };
  const app = {
    state: { lens },
    registerLens: (l, opts) => {
      calls.lens.push({ lens: l, group: opts?.group });
      app.state.lens = app.state.lens?.id === l.id ? l : app.state.lens;
    },
    registerOverlay: (o) => calls.overlays.push(o),
    requestDraw: () => calls.draws++,
    cityById: new Map([
      ["14460", { id: "14460", cell: 1, footprint: [1, 2] }],
      ["31080", { id: "31080", cell: 5 }],
    ]),
    w: {
      grid: {
        size: 9, cx: (i) => i * 10, cy: (i) => 0,
        neighbour: (i, d) => (d === 0 && i % 3 < 2 && i + 1 < 9 ? i + 1 : -1),
        corners: Array.from({ length: 6 }, (_, k) => [k, k + 1]),
      },
      raw: { owner: OWNER, states: [{ abbr: "OH", fips: "39" }, { abbr: "PA", fips: "42" }] },
    },
  };
  return { app, calls };
}

const state = (code) => ({ kind: "state", id: code === "OH" ? "39" : "42", state: code });
const metro = (id) => ({ kind: "metro", id, name: "x", state: "MA" });

test("My record sums Points per place, a metro over its state, and leaves a place with nothing settled without a value", () => {
  const { app } = fakeApp();
  const values = recordValues(app, [
    { place: state("OH"), points: 40 }, { place: state("OH"), points: -10 },
    { place: metro("14460"), points: 5 }, { place: metro("14460"), points: 2 }, { place: metro("00000"), points: 9 },
  ]);
  assert.deepEqual(values, [30, 7, 7, 30, null, null, null, null, null], "Ohio sums to 30, the footprint of Boston to 7, Pennsylvania and the water to nothing");
  assert.deepEqual(recordValues(app, []), new Array(9).fill(null));
  const pa = recordValues(app, [{ place: metro("31080"), points: -4 }, { place: state("PA"), points: 8 }]);
  assert.deepEqual(pa.slice(4), [8, -4, 8, 8, null], "a metro without a footprint is its one hex");
});

test("the lens is symmetric around 0 so a loss and a win of the same size are the same distance from the middle", () => {
  const { app } = fakeApp();
  const lens = recordLens(app, [{ place: state("OH"), points: 40 }, { place: state("PA"), points: -12.4 }]);
  assert.equal(lens.id, RECORD_ID);
  assert.equal(lens.name, "My record");
  assert.deepEqual(lens.domain, [-40, 40]);
  assert.equal(lens.ramp.length, 5);
  assert.equal(recordLens(app, []).domain[1], 1, "an empty record still has a scale");
});

// A Question's place and the instant of its Release, as createLenses reads them from a packet.
const at = (place, release = "2026-12-01T15:00:00.000Z") => ({ place, at: Date.parse(release) });

test("a row of the record is a settled or skipped Question with Points, and the week on show wins over the record", () => {
  const files = weekFiles();
  const week = buildWeek({ files, meId: P.ada, now: AFTER_PRINT });
  const record = {
    questions: [
      { turn: "2026-W49", question: "EIA-OH/2026-11-30", result: "settled", points: 12 },
      { turn: "2026-W49", question: "EIA-PA/2026-11-30", result: "skip", points: 0 },
      { turn: "2026-W49", question: "EIA-CA/2026-11-30", result: "void", points: 0 },
      { turn: "2026-W49", question: "EIA-NY/2026-11-30", result: "settled", points: null },
      { turn: "2026-W49", question: "EIA-TX/2026-11-30", result: "settled", points: 3 },
      { turn: "2026-W50", question: "EIA-OH/2026-12-07", result: "settled", points: 1 },
    ],
  };
  const places = {
    "2026-W49": { "EIA-OH/2026-11-30": at(state("OH")), "EIA-PA/2026-11-30": at(state("PA")), "EIA-CA/2026-11-30": at(state("OH")), "EIA-NY/2026-11-30": at(state("OH")) },
  };
  const rows = recordRows(record, week, (t, q) => places[t]?.[q] ?? null, AFTER_PRINT);
  assert.deepEqual(rows.map((r) => r.points).sort((a, b) => a - b), [-14.5, 0, 12, 40], "a place the packet does not name, a Void with its 0 Points and an empty row are out; this week's own Points replace the record's");
  const spectator = recordRows(null, buildWeek({ files, meId: null, now: AFTER_PRINT }), () => null, AFTER_PRINT);
  assert.deepEqual(spectator, []);
});

test("a record row counts only once the clock has passed its Release, as a card and a pill do", () => {
  const week = buildWeek({ files: weekFiles(), meId: P.ada, now: AFTER_PRINT });
  const record = { questions: [{ turn: "2026-W49", question: "EIA-OH/2026-11-30", result: "settled", points: 555 }] };
  const places = { "2026-W49": { "EIA-OH/2026-11-30": at(state("OH"), "2026-12-11T13:30:00.000Z") } };
  const lookup = (t, q) => places[t]?.[q] ?? null;
  assert.ok(!recordRows(record, week, lookup, AFTER_PRINT).some((r) => r.points === 555), "the file holds 555 for a Release the clock has not reached");
  assert.ok(recordRows(record, week, lookup, Date.parse("2026-12-11T13:30:00.000Z")).some((r) => r.points === 555), "and it counts from the Release itself");
  assert.ok(!recordRows(record, week, (t, q) => ({ place: state("OH"), at: NaN }), AFTER_PRINT).some((r) => r.points === 555), "a Release the packet does not date never counts");
});

test("a landed Question the viewer has no Score for is out of My record, not a settled 0", () => {
  const files = weekFiles();
  delete files.scores.players[P.ada].forecasts["EIA-BOSTON/2026-12-07"];
  const week = buildWeek({ files, meId: P.ada, now: AFTER_PRINT });
  assert.deepEqual(recordRows(null, week, () => null, AFTER_PRINT).map((r) => r.points), [40]);
});

test("a record row that is also on the week on show counts once, at the week's Points", () => {
  const week = buildWeek({ files: weekFiles(), meId: P.ada, now: AFTER_PRINT });
  const record = { questions: [{ turn: "2026-W50", question: "EIA-OH/2026-12-07", result: "settled", points: 40 }, { turn: "2026-W50", question: "EIA-BOSTON/2026-12-07", result: "settled", points: -14.5 }] };
  const places = { "2026-W50": { "EIA-OH/2026-12-07": at(state("OH")), "EIA-BOSTON/2026-12-07": at(metro("14460")) } };
  const rows = recordRows(record, week, (t, q) => places[t]?.[q] ?? null, AFTER_PRINT);
  assert.deepEqual(rows.map((r) => r.points).sort((a, b) => a - b), [-14.5, 40], "two Questions, two rows: the pipeline's copy of this Turn does not count twice");
});

function leagueWith(governors, players) {
  const f = weekFiles().league;
  return { ...f, governors, players: [...f.players, ...players] };
}
const gov = (player, n = 5) => ({ player, n, standing: 1 });
const extra = (i, kind = "human") => ({ id: `p${i}`, name: `P${i}`, kind, owner: null, rank: 10 + i, title: "Settler", governs: [], golden_age: null, points: 0 });

test("Governors is the top twelve Players by states governed plus other, and a hidden kind takes nothing from the rest", () => {
  const { app } = fakeApp();
  const players = Array.from({ length: 14 }, (_, i) => extra(i, i === 0 ? "agent" : "human"));
  const governors = Object.fromEntries(players.map((p, i) => [`S${i}`, gov(p.id)]));
  governors.OH = gov(P.ada);
  governors.PA = gov("p0");
  const league = leagueWith(governors, players);
  const lens = governorsLens(app, league);
  assert.equal(lens.format, "category");
  assert.equal(lens.categories.length, TOP + 1);
  assert.equal(lens.categories[0].id, "p0", "two states beat one");
  assert.equal(lens.categories.at(-1).id, "other");
  assert.deepEqual(lens.domain, [0, TOP]);
  assert.equal(lens.ramp.length, TOP + 1);
  const ada = lens.categories.findIndex((c) => c.id === P.ada);
  assert.ok(ada > 0, "Ada governs one state, so she is coloured after p0");
  assert.deepEqual(lens.values.slice(0, 4), [ada, ada, ada, ada], "Ohio is one colour");
  assert.equal(lens.values[4], 0, "Pennsylvania is p0's");
  assert.equal(lens.values[8], null, "water is nobody's");

  const agents = governorsLens(app, league, "agent");
  assert.equal(agents.values[0], null, "a human Governor's state has no colour under Agents");
  assert.equal(agents.values[4], 0);
  assert.deepEqual(agents.categories.map((c) => c.id), lens.categories.map((c) => c.id), "the same colours: a filter promotes nobody");
  const humans = governorsLens(app, league, "human");
  assert.equal(humans.values[4], null);
  assert.notEqual(humans.values[0], null);
});

test("a Governor beyond the twelfth is other, with and without a filter", () => {
  const { app } = fakeApp();
  const players = Array.from({ length: 13 }, (_, i) => extra(i, i === 12 ? "agent" : "human"));
  const governors = Object.fromEntries(players.map((p, i) => [`S${i}`, gov(p.id)]));
  governors.OH = gov("p12");
  governors.PA = gov("p0");
  const league = leagueWith(governors, players);
  const other = governorsLens(app, league).categories.length - 1;
  assert.equal(governorTally(league)[0].n, 2, "p0 and p12 each govern two");
  const lens = governorsLens(app, league, "agent");
  assert.equal(lens.values[4], null, "p0 is a human");
  assert.ok(lens.values[0] !== null);
  assert.ok(lens.categories.length - 1 === other);
});

test("with no Governor at all the lens still has the two categories a categorical lens needs", () => {
  const { app } = fakeApp();
  const lens = governorsLens(app, leagueWith({}, []));
  assert.ok(lens.categories.length >= 2);
  assert.deepEqual(lens.domain, [0, lens.categories.length - 1]);
  assert.ok(lens.values.every((v) => v === null));
});

test("the states a Player governs come from their League row, and the outline is only where the state meets another", () => {
  const { app } = fakeApp();
  const league = leagueWith({}, []);
  league.players.find((p) => p.id === P.ada).governs = ["OH", "ZZ"];
  const set = governedStates(app, league, P.ada);
  assert.deepEqual([...set], [0]);
  assert.equal(governedStates(app, league, P.bea).size, 0);
  const segs = { n: 0 };
  class FakePath { moveTo() { segs.n++; } lineTo() {} }
  outlinePath(app, set, FakePath);
  assert.equal(segs.n, 22, "twenty-four edges of four cells less the two between Ohio's own cells");
});

function lensesRig({ week, record = null, packets = {}, recordFails = false, legend = true } = {}) {
  const { app, calls } = fakeApp();
  const doc = createDocument();
  const legendEl = doc.createElement("div");
  const fetches = { record: 0, packet: [] };
  const fails = { record: recordFails, packet: false };
  const data = {
    record: async () => {
      fetches.record++;
      if (fails.record) throw new Error("offline");
      return record;
    },
    packet: async (turn) => {
      fetches.packet.push(turn);
      if (fails.packet) throw new Error("offline");
      return packets[turn] ?? null;
    },
  };
  const lenses = createLenses(app, { data, now: () => AFTER_PRINT, documentRef: legend ? { getElementById: (id) => (id === "legend" ? legendEl : null) } : null });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { app, calls, lenses, legendEl, fetches, fails, settle, doc };
}

const richWeek = (meId = P.ada) => {
  const files = weekFiles();
  files.league = leagueWith({ OH: gov(P.ada, 6), PA: gov(P.bot, 5) }, []);
  files.league.players.find((p) => p.id === P.ada).governs = ["OH"];
  return buildWeek({ files, meId, now: AFTER_PRINT });
};

test("the lenses register under Game once there is a League and a record, and not again for the same thing", async () => {
  const r = lensesRig({ record: { questions: [] } });
  r.lenses.set(richWeek());
  await r.settle();
  const ids = r.calls.lens.map((c) => c.lens.id);
  assert.deepEqual(ids.sort(), [GOVERNORS_ID, RECORD_ID].sort());
  assert.ok(r.calls.lens.every((c) => c.group.id === "game" && c.group.name === "Game"));
  const rec = r.calls.lens.find((c) => c.lens.id === RECORD_ID).lens;
  assert.deepEqual(rec.values.slice(0, 5), [40, -14.5, -14.5, 40, null], "Ohio's 40, Boston's footprint over it, Pennsylvania unsettled");
  const n = r.calls.lens.length;
  r.lenses.set(richWeek());
  await r.settle();
  assert.equal(r.calls.lens.length, n, "the same League and the same record register nothing");
});

test("a signed-out visitor gets Governors and no My record, and a spectator in Release week gets one only from their record", async () => {
  const out = lensesRig({});
  out.lenses.set(richWeek(null));
  await out.settle();
  assert.deepEqual(out.calls.lens.map((c) => c.lens.id), [GOVERNORS_ID]);
  assert.equal(out.fetches.record, 0);

  const bea = lensesRig({ record: null });
  bea.lenses.set(richWeek(P.cy));
  await bea.settle();
  assert.deepEqual(bea.calls.lens.map((c) => c.lens.id), [GOVERNORS_ID], "no record and nothing landed of theirs");
});

test("a record that will not load or a packet that is missing leaves the other lens alone and breaks nothing", async () => {
  const down = lensesRig({ recordFails: true });
  down.lenses.set(richWeek());
  await down.settle();
  assert.deepEqual(down.calls.lens.map((c) => c.lens.id), [GOVERNORS_ID, RECORD_ID], "this week's landed Points still colour the map");
  const r = lensesRig({ record: { questions: [{ turn: "2026-W49", question: "EIA-OH/2026-11-30", result: "settled", points: 12 }] }, packets: {} });
  r.lenses.set(richWeek());
  await r.settle();
  assert.deepEqual(r.fetches.packet, ["2026-W49"]);
  assert.deepEqual(r.calls.lens.at(-1).lens.values.slice(0, 4), [40, -14.5, -14.5, 40], "no packet, no place: only this week's Points are on the map");

  const packet = { questions: [{ id: "EIA-OH/2026-11-30", release: { at: "2026-12-01T15:00:00.000Z" }, series: { place: { kind: "state", id: 39, name: "Ohio", state: "OH" } } }] };
  const both = lensesRig({ record: { questions: [{ turn: "2026-W49", question: "EIA-OH/2026-11-30", result: "settled", points: 12 }] }, packets: { "2026-W49": packet } });
  both.lenses.set(richWeek());
  await both.settle();
  assert.deepEqual(both.calls.lens.at(-1).lens.values.slice(0, 4), [52, -14.5, -14.5, 52], "an earlier Turn's 12 and this week's 40 are Ohio's 52");
});

test("a record or a packet that failed to load is asked for again with the next week, not kept as empty for the page's life", async () => {
  mock.method(console, "warn", () => {});
  const packet = { questions: [{ id: "EIA-OH/2026-11-30", release: { at: "2026-12-01T15:00:00.000Z" }, series: { place: { kind: "state", id: 39, name: "Ohio", state: "OH" } } }] };
  const r = lensesRig({ record: { questions: [{ turn: "2026-W49", question: "EIA-OH/2026-11-30", result: "settled", points: 12 }] }, packets: { "2026-W49": packet }, recordFails: true });
  r.lenses.set(richWeek());
  await r.settle();
  assert.deepEqual(r.calls.lens.at(-1).lens.values.slice(0, 4), [40, -14.5, -14.5, 40], "the record is down: this week's Points alone");

  r.fails.record = false;
  r.fails.packet = true;
  r.lenses.set(richWeek());
  await r.settle();
  assert.deepEqual(r.calls.lens.at(-1).lens.values.slice(0, 4), [40, -14.5, -14.5, 40], "the record is back but its packet is down: still this week's Points alone");

  r.fails.packet = false;
  r.lenses.set(richWeek());
  await r.settle();
  assert.deepEqual(r.calls.lens.at(-1).lens.values.slice(0, 4), [52, -14.5, -14.5, 52], "both answer: the earlier Turn's 12 joins Ohio's 40 without a reload");
  mock.restoreAll();
});

test("the Human and Agent buttons go under the Governors legend once, and a click registers the filtered lens", async () => {
  const r = lensesRig({ record: null });
  r.lenses.set(richWeek(null));
  await r.settle();
  r.app.state.lens = r.calls.lens[0].lens;
  r.lenses.ensureFilter();
  r.lenses.ensureFilter();
  assert.equal(r.legendEl.querySelectorAll("[data-pr=governor-filter]").length, 1);
  const buttons = r.legendEl.querySelectorAll("[data-pr=governor-kind]");
  assert.deepEqual(buttons.map((b) => b.textContent), ["All", "Humans", "Agents"]);
  assert.equal(buttons[0].getAttribute("aria-pressed"), "true");
  buttons[2].click();
  assert.equal(r.lenses.kind, "agent");
  const lens = r.calls.lens.at(-1).lens;
  assert.equal(lens.values[0], null, "Ohio's Governor is a human");
  assert.notEqual(lens.values[4], null, "Pennsylvania's is an Agent");
  r.legendEl.replaceChildren(); // the core redraws the legend on registration
  r.lenses.ensureFilter();
  assert.equal(r.legendEl.querySelector("[data-pr=governor-kind][data-kind=agent]").getAttribute("aria-pressed"), "true");
  r.legendEl.querySelector("[data-pr=governor-kind][data-kind=agent]").click();
  const n = r.calls.lens.length;
  r.lenses.setKind("nonsense");
  assert.equal(r.calls.lens.length, n);
});

test("no buttons appear under another lens's legend", async () => {
  const r = lensesRig({});
  r.lenses.set(richWeek(null));
  await r.settle();
  r.app.state.lens = { id: "density" };
  r.lenses.ensureFilter();
  assert.ok(r.legendEl.querySelector("[data-pr=governor-filter]") === null);
  assert.ok(filterHtml("human").includes('data-kind="human" aria-pressed="true"'));
});

test("the states a Player governs are outlined only while My record is the lens", async () => {
  const r = lensesRig({ record: { questions: [] } });
  r.lenses.set(richWeek());
  await r.settle();
  assert.equal(r.calls.overlays.length, 1);
  const overlay = r.calls.overlays[0];
  const strokes = [];
  const ctx = { stroke: (p) => strokes.push(p), set lineWidth(v) {}, set strokeStyle(v) {}, set lineJoin(v) {}, set lineCap(v) {} };
  r.app.state.lens = { id: "density" };
  overlay.draw(ctx, { scale: 2 });
  assert.equal(strokes.length, 0);
  r.app.state.lens = { id: RECORD_ID };
  overlay.draw(ctx, { scale: 2 });
  assert.equal(strokes.length, 2, "a dark halo and the gold line");
});

test("a map with no Turn or a null week touches nothing", () => {
  const r = lensesRig({});
  r.lenses.set(null);
  assert.equal(r.calls.lens.length, 0);
  assert.equal(r.calls.overlays.length, 0);
});

test("My record's scale reaches the largest loss as well as the largest win", () => {
  const { app } = fakeApp();
  assert.deepEqual(recordLens(app, [{ place: state("OH"), points: -60 }, { place: state("PA"), points: 10 }]).domain, [-60, 60], "a loss of 60 is the widest");
  assert.deepEqual(recordLens(app, [{ place: state("OH"), points: -0.2 }]).domain, [-1, 1], "never narrower than one Point");
});

/** One cell per state: S0, S1, ..., with a Player per state. */
function crowdMap(n) {
  const codes = Array.from({ length: n }, (_, i) => `S${i}`);
  const app = { w: { grid: { size: n }, raw: { owner: codes.map((_, i) => i), states: codes.map((c) => ({ abbr: c })) } } };
  const players = codes.map((c, i) => ({ ...extra(i, i === 0 ? "agent" : "human"), rank: i + 1 }));
  return { app, league: leagueWith(Object.fromEntries(codes.map((c, i) => [c, gov(`p${i}`)])), players) };
}

test("the thirteenth Governor is Other: Other's colour on the map, Other's count in the legend, and no top colour reused", () => {
  const { app, league } = crowdMap(TOP + 2);
  const lens = governorsLens(app, league);
  const other = lens.categories.length - 1;
  assert.equal(lens.categories[other].id, "other");
  assert.deepEqual(lens.values.slice(0, TOP), Array.from({ length: TOP }, (_, i) => i), "the top twelve each have their own colour");
  assert.deepEqual(lens.values.slice(TOP), [other, other], "the thirteenth and fourteenth share Other's");
  assert.equal(lens.categories[other].description, "2 states", "Other counts the Players after the twelfth, not the twelfth too");
  assert.equal(lens.categories[0].name, "P0 (Agent)", "an Agent's name carries the word in the legend");
  assert.equal(lens.categories[1].name, "P1");
  assert.equal(lens.categories[other].color, lens.ramp[other]);
  assert.ok(!lens.ramp.slice(0, TOP).includes(lens.ramp[other]), "Other's colour is its own");
  assert.equal(lens.cellLabel(TOP + 1), "P13", "the hover still names the Governor");
});

test("a league.json whose names, kinds or ranks change after the first read registers the Governors lens again, and an identical read does not", async () => {
  const cases = {
    name: (league) => { league.players.find((p) => p.id === P.bot).name = "Renamed"; },
    kind: (league) => { league.players.find((p) => p.id === P.bot).kind = "human"; },
    rank: (league) => { league.players.find((p) => p.id === P.bot).rank = 9; },
  };
  for (const [what, mutate] of Object.entries(cases)) {
    const r = lensesRig({});
    r.lenses.set(richWeek(null));
    await r.settle();
    const n = r.calls.lens.length;
    r.lenses.set(richWeek(null));
    await r.settle();
    assert.equal(r.calls.lens.length, n, `${what}: the same file registers nothing`);
    const changed = richWeek(null);
    mutate(changed.league);
    r.lenses.set(changed);
    await r.settle();
    assert.equal(r.calls.lens.length, n + 1, `${what}: a changed ${what} registers the lens again`);
  }
  const r = lensesRig({});
  r.lenses.set(richWeek(null));
  const renamed = richWeek(null);
  renamed.league.players.find((p) => p.id === P.bot).name = "Renamed";
  r.lenses.set(renamed);
  await r.settle();
  assert.ok(r.calls.lens.at(-1).lens.categories.some((c) => c.name.startsWith("Renamed")), "the new name is on the legend");
});

test("a record row whose Release the clock has not reached colours nothing on the map", async () => {
  const packet = { questions: [{ id: "DOL-AR/2026-11-30", release: { at: "2026-12-11T13:30:00.000Z" }, series: { place: { kind: "state", id: 39, name: "Ohio", state: "OH" } } }] };
  const r = lensesRig({ record: { questions: [{ turn: "2026-W49", question: "DOL-AR/2026-11-30", result: "settled", points: 555 }] }, packets: { "2026-W49": packet } });
  r.lenses.set(richWeek());
  await r.settle();
  assert.deepEqual(r.calls.lens.find((c) => c.lens.id === RECORD_ID).lens.values.slice(0, 4), [40, -14.5, -14.5, 40], "the 555 of a Release that has not happened is not on the map");
});
