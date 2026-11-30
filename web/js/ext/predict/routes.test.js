import { test } from "node:test";
import assert from "node:assert/strict";
import { linkPath, parseRoute } from "./link.js";
import { createSharedWeek, leaveRoute, planRoute } from "./routes.js";
import { createWeekData, lockName } from "./week.js";
import { AFTER_PRINT, WEEK_LOCK, WEEK_PLAYER as P, weekFiles } from "./testkit.js";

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

const PLAN = { open: "2026-W51", lockAt: Date.parse("2026-12-14T05:00:00Z"), questionIds: ["A/2026-12-14", "B/2026-12-14", "C/2026-12-14"] };
const at = (iso) => ({ ...PLAN, now: Date.parse(iso) });

test("before the Lock a /t/ link opens the Turn, on its Question; an /r/ link names nothing", () => {
  const now = at("2026-12-10T12:00:00Z");
  assert.deepEqual(planRoute({ kind: "t", turn: "2026-W51", player: null, question: null }, now), { view: "turn", index: null });
  assert.deepEqual(planRoute({ kind: "t", turn: "2026-W51", player: null, question: "B/2026-12-14" }, now), { view: "turn", index: 1 });
  assert.deepEqual(planRoute({ kind: "t", turn: "2026-W51", player: null, question: "Z/2026-12-14" }, now), { view: "turn", index: null }, "a Question the Turn lacks lands on the Turn");
  assert.deepEqual(planRoute({ kind: "r", turn: "2026-W51", player: "p1", question: null }, now), { view: "none" }, "a Player's results do not exist before the Lock");
});

test("after the Lock, and for any earlier Turn, a link opens Release week, for the Player it names", () => {
  const after = at("2026-12-14T05:00:00Z");
  assert.deepEqual(planRoute({ kind: "t", turn: "2026-W51", player: null, question: "B/2026-12-14" }, after), { view: "week", turn: "2026-W51", player: null, question: "B/2026-12-14" }, "the Lock itself counts as locked");
  assert.deepEqual(planRoute({ kind: "r", turn: "2026-W51", player: "p1", question: null }, after), { view: "week", turn: "2026-W51", player: "p1", question: null });
  const before = at("2026-12-10T12:00:00Z");
  assert.deepEqual(planRoute({ kind: "r", turn: "2026-W50", player: "p1", question: Q }, before), { view: "week", turn: "2026-W50", player: "p1", question: Q });
  assert.deepEqual(planRoute({ kind: "t", turn: "2026-W50", player: null, question: null }, before), { view: "week", turn: "2026-W50", player: null, question: null });
});

test("a Turn that has not opened names nothing", () => {
  assert.deepEqual(planRoute({ kind: "t", turn: "2026-W52", player: null, question: null }, at("2026-12-20T00:00:00Z")), { view: "none" });
  assert.deepEqual(planRoute({ kind: "r", turn: "2027-W01", player: "p1", question: null }, at("2026-12-20T00:00:00Z")), { view: "none" });
});

test("leaveRoute puts the address back on the map, keeping the query and the hash, and leaves other paths alone", () => {
  const calls = [];
  const win = (pathname) => ({ location: { pathname, search: "?a=1", hash: "#turn=week" }, history: { state: { s: 1 }, replaceState: (...a) => calls.push(a) } });
  leaveRoute(win("/r/p1/2026-W50"));
  assert.deepEqual(calls, [[{ s: 1 }, "", "/?a=1#turn=week"]]);
  leaveRoute(win("/"));
  leaveRoute(win("/index.html"));
  assert.equal(calls.length, 1);
  assert.doesNotThrow(() => leaveRoute({ location: { pathname: "/t/2026-W50" }, history: { replaceState() { throw new Error("sandbox"); } } }));
});

// --- the pinned week ------------------------------------------------------------------------------------------------

function pinRig({ viewer = null, files = weekFiles(), load } = {}) {
  const clock = { t: AFTER_PRINT };
  const pins = [];
  const sheet = { session: { player: viewer ? { id: viewer, name: "V" } : null }, pinWeek: (p) => pins.push(p) };
  const queue = [];
  const timers = { set: (fn) => (queue.push(fn), queue.length), clear: () => {} };
  const loads = [];
  const data = {
    load: load ?? (async (turn) => (loads.push(turn), turn === "2026-W50" ? files : null)),
    refresh: async (f) => (loads.push("refresh"), data.next ?? f),
  };
  const places = [];
  const shared = createSharedWeek({
    data, sheet, makePlace: (qs) => (places.push(qs.length), { id: places.length }), stateName: (s) => s, playTurn: "2026-W51", now: () => clock.t, timers, pollMs: 60_000,
  });
  return { shared, sheet, pins, queue, loads, places, data, clock };
}

test("a link to a Player's week pins the week for that Player, named, with the Question open and Play on the open Turn", async () => {
  const r = pinRig({ viewer: P.ada });
  assert.equal(await r.shared.show({ turn: "2026-W50", player: P.bea, question: Q }), true);
  assert.equal(r.pins.length, 1);
  const [pin] = r.pins;
  assert.equal(pin.week.meId, P.bea);
  assert.equal(pin.week.self, false, "Bea is not the visitor, so the week says Bea where it would say you");
  assert.equal(pin.week.summary.points, -10);
  assert.equal(pin.expand, Q);
  assert.equal(pin.playTurn, "2026-W51");
  assert.equal(pin.weekPlace.id, 1);
  assert.equal(r.places[0], 3, "the map holds the places of the week's three Questions");
});

test("a link to the Turn alone is the visitor's own week, or a spectator's when they are not a Player", async () => {
  const own = pinRig({ viewer: P.ada });
  await own.shared.show({ turn: "2026-W50", player: null, question: null });
  assert.deepEqual([own.pins[0].week.meId, own.pins[0].week.self, own.pins[0].week.summary.spectator], [P.ada, true, false]);
  const out = pinRig({ viewer: null });
  await out.shared.show({ turn: "2026-W50", player: null, question: null });
  assert.deepEqual([out.pins[0].week.meId, out.pins[0].week.summary.spectator], [null, true]);
  const self = pinRig({ viewer: P.ada });
  await self.shared.show({ turn: "2026-W50", player: P.ada, question: null });
  assert.equal(self.pins[0].week.self, true, "a Player opening their own /r/ link is the visitor");
});

test("a Turn with no files shows nothing, and says so", async () => {
  const r = pinRig();
  assert.equal(await r.shared.show({ turn: "2026-W49", player: null, question: null }), false);
  assert.deepEqual(r.pins, []);
  const broken = pinRig({ files: { ...weekFiles(), scores: { questions: "nope" } } });
  assert.equal(await broken.shared.show({ turn: "2026-W50", player: null, question: null }), false);
  assert.deepEqual(broken.pins, []);
});

test("a read that fails reads as a Turn with no files: nothing shown, nothing thrown", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const refused = pinRig({ load: async () => { throw new TypeError("Failed to fetch"); } });
    assert.equal(await refused.shared.show({ turn: "2026-W50", player: P.ada, question: Q }), false);
    assert.deepEqual(refused.pins, []);
    assert.equal(refused.queue.length, 0, "nothing is scheduled for a week that never showed");
    const files = weekFiles();
    const served = {
      "turns/2026-W50/packet.json": files.packet,
      [`turns/2026-W50/dump-${lockName(Date.parse(files.packet.lock_at))}.json`]: files.dump,
    };
    const { load } = createWeekData({ fetchFn: async (url) => (url in served ? Response.json(served[url]) : new Response("boom", { status: 500 })), root: "" });
    const fiveHundred = pinRig({ load });
    assert.equal(await fiveHundred.shared.show({ turn: "2026-W50", player: null, question: null }), false, "a 500 on scores.json");
    assert.deepEqual(fiveHundred.pins, []);
  } finally {
    console.warn = warn;
  }
});

test("the week is read for the visitor again when the session arrives, and the Question is opened once", async () => {
  const r = pinRig();
  await r.shared.show({ turn: "2026-W50", player: null, question: Q });
  assert.equal(r.pins[0].week.summary.spectator, true);
  r.sheet.session = { player: { id: P.ada, name: "Ada" } };
  r.shared.refreshSession();
  assert.equal(r.pins.length, 2);
  assert.equal(r.pins[1].week.meId, P.ada);
  assert.equal(r.pins[1].expand, null, "a second pin asks for no Question: the sheet keeps the first request until it draws the card (share-links.dom.test.js)");
  assert.equal(r.pins[1].weekPlace, r.pins[0].weekPlace, "the places on the map are made once");
});

test("while a Print is due the week is read again every minute, and stops once every Print has landed", async () => {
  const r = pinRig({ viewer: P.ada });
  await r.shared.show({ turn: "2026-W50", player: null, question: null });
  assert.equal(r.queue.length, 1, "a Print is due, so a read is scheduled");
  const landed = weekFiles();
  landed.scores.questions[2] = { ...landed.scores.questions[2], status: "settled", print: 2100, naive: { value: 2000, score: 100, points: 0 }, spread: { low: 1800, median: 2000, high: 2300, score: 90, points: 3 } };
  r.data.next = landed;
  r.clock.t = Date.parse("2026-12-11T14:00:00Z");
  await r.queue.shift()();
  assert.equal(r.loads.at(-1), "refresh");
  assert.equal(r.pins.length, 2);
  assert.equal(r.pins[1].expand, null);
  assert.equal(r.pins[1].week.summary.settled, 3);
  assert.equal(r.queue.length, 0, "nothing is due any more, so nothing is scheduled");
});

test("a week the visitor left is not read again or pinned again", async () => {
  const r = pinRig({ viewer: P.ada });
  await r.shared.show({ turn: "2026-W50", player: null, question: null });
  const poll = r.queue.shift();
  r.shared.stop();
  await poll();
  assert.equal(r.loads.includes("refresh"), false);
  r.shared.refreshSession();
  assert.equal(r.pins.length, 1);
});

test("a read that was slow when the visitor asked for another week does not pin the old one", async () => {
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const r = pinRig({ load: async (turn) => (calls.push(turn), calls.length === 1 ? slow : weekFiles()) });
  const first = r.shared.show({ turn: "2026-W50", player: P.ada, question: null });
  const second = r.shared.show({ turn: "2026-W50", player: P.bea, question: null });
  assert.equal(await second, true);
  release(weekFiles());
  assert.equal(await first, false);
  assert.deepEqual(r.pins.map((p) => p.week.meId), [P.bea]);
});

test("the Lock of the week is the Turn's own, not the page's", async () => {
  const r = pinRig({ viewer: P.ada });
  await r.shared.show({ turn: "2026-W50", player: P.ada, question: null });
  assert.equal(r.pins[0].week.lockAt, WEEK_LOCK);
});
