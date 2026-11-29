// Share, path links and reminders as the real sheet wires them, over the fake document: where the Share buttons stand,
// what link and card each asks for, the Release week a link pins, the strip on a deep-linked Question, the reminder
// offer after a first save, and the Scenario's Share. cards.test.js, share.test.js, remind.test.js and routes.test.js
// hold the modules' own rules.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as cards from "./cards.js";
import { createCoach } from "./coach.js";
import { normalizeScenario } from "./data.js";
import { createRemind, OFFER_TEXT } from "./remind.js";
import { createPlay, createResults, createScenarioDrafts } from "./scenarios.js";
import { createSheet } from "./sheet.js";
import {
  AFTER_PRINT, BEFORE_PRINT, createDocument, draftBook, NOW, recordingApi, recordingStorage, settle, turnOf, WEEK_PLAYER as P, weekFiles,
} from "./testkit.js";
import { buildWeek } from "./week.js";

const GLOBALS = ["document", "location", "localStorage", "sessionStorage", "history"];
const real = new Map(GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
afterEach(() => {
  for (const [k, descriptor] of real) {
    if (descriptor) Object.defineProperty(globalThis, k, descriptor);
    else delete globalThis[k];
  }
});
const set = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });

const ORIGIN = "https://usgame.test";
const BOSTON = "EIA-BOSTON/2026-12-07";
const OHIO = "EIA-OH/2026-12-07";
const session = (id, name = "Ada") => ({ player: { id, kind: "human", name }, signedIn: true, hasSavedForecast: true });
const SIGNED_OUT = { player: null, signedIn: false, hasSavedForecast: false };
const NEW_PLAYER = { player: { id: "p1", kind: "human", name: "Ann" }, signedIn: true, hasSavedForecast: false };

/** An element is not there. Asserting on the element itself would have the runner print a document that points at itself. */
const absent = (el, why = "the element is not there") => assert.ok(el === null, why);

/** A Share popover that records what it was asked to open. */
function fakeShare() {
  const opens = [];
  return { opens, closes: 0, open(target, anchor) { opens.push({ target, anchor }); }, close() { this.closes += 1; } };
}

/** The real sheet over a fake document, with the week of 2026-W50 on it. */
function mount({ meId = null, now = AFTER_PRINT, files = weekFiles(), share = fakeShare(), remind = null, api = recordingApi(), unpinned, late = false, onSession } = {}) {
  const doc = createDocument();
  set("document", doc);
  set("location", { origin: ORIGIN, pathname: "/", search: "", hash: "" });
  set("history", { state: null, pushState() {}, replaceState() {} });
  set("localStorage", recordingStorage());
  set("sessionStorage", recordingStorage());
  const dock = doc.createElement("div");
  doc.body.appendChild(dock);
  const app = { mode: null, setMode() {}, ui: { dock: () => dock, undock: () => dock.replaceChildren() } };
  const framed = [];
  const hidden = [];
  const place = { frame: (q) => framed.push(`turn:${q.id}`), show() {}, hide() {} };
  const weekPlace = { frame: (q) => framed.push(`week:${q.id}`), show() {}, hide: () => hidden.push("week") };
  const drafts = draftBook();
  const model = turnOf();
  const sheet = createSheet({
    app, model, drafts, place, coach: createCoach({ storage: recordingStorage() }), api,
    scenarios: { index: async () => null, results: createResults({ storage: recordingStorage() }) }, now: () => NOW,
    share, remind, onUnpin: () => unpinned?.(), onSession: () => onSession?.(),
  });
  const build = (id = meId, over = {}) => buildWeek({ files, meId: id, now, stateName: (s) => s, ...over });
  if (!late) sheet.setSession(meId ? session(meId) : SIGNED_OUT, []);
  sheet.setWeek(build(meId), { weekPlace });
  const $ = (s) => dock.querySelector(s);
  const all = (s) => dock.querySelectorAll(s);
  const shares = () => all("[data-pr]").filter((e) => e.dataset.pr.startsWith("share"));
  return { doc, dock, sheet, share, drafts, model, api, place, weekPlace, framed, hidden, build, meId, $, all, shares, text: (s) => $(s)?.textContent ?? null };
}

// --- where Share stands, and what it asks for -----------------------------------------------------------------------

test("Share shows after the first Print and not before, and a Question's only once it landed", () => {
  const before = mount({ meId: P.ada, now: BEFORE_PRINT });
  before.sheet.open({ kind: "week" });
  assert.equal(before.shares().length, 0, "no Print has landed, so there is no card to share");
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "week" });
  assert.equal(m.all('[data-pr="share-turn"]').length, 1);
  assert.deepEqual(m.all('[data-pr="card"]').map((c) => [c.dataset.state, !!c.querySelector('[data-pr="share-question"]')]), [["landed", true], ["landed", true], ["pending", false]]);
  assert.deepEqual(m.all('[data-pr="league-row"]').map((r) => !!r.querySelector('[data-pr="share-player"]')), [true, true, true]);
  assert.equal(m.all('[data-pr="baseline"]').filter((r) => r.querySelector('[data-pr="share-player"]')).length, 0, "a Baseline is not a Player to share");
});

test("a sheet with no Share popover shows no Share button", () => {
  const m = mount({ meId: P.ada, share: null });
  m.sheet.open({ kind: "week" });
  assert.equal(m.shares().length, 0);
});

test("a signed-in Player's Turn button asks for their /r/ link and their Turn card", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "week" });
  m.$('[data-pr="share-turn"]').click();
  const { target, anchor } = m.share.opens[0];
  assert.equal(target.link, `${ORIGIN}/r/${P.ada}/2026-W50`);
  assert.equal(target.fileName, "turn-2026-W50.png");
  assert.equal(anchor.dataset.pr, "share-turn");
  const spec = target.spec(cards);
  assert.deepEqual([spec.kind, spec.headPoints, spec.who.name], ["turn", "+26 pts", "Ada"]);
});

test("a Question's Share asks for its /r/ link and its card, and the file is named for the Question", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "week" });
  m.all('[data-pr="card"]')[1].querySelector('[data-pr="share-question"]').click();
  const { target } = m.share.opens[0];
  assert.equal(target.link, `${ORIGIN}/r/${P.ada}/2026-W50/${OHIO}`);
  assert.equal(target.fileName, "question-EIA-OH-2026-12-07.png", "the slash of the id does not reach a file name");
  const spec = target.spec(cards);
  assert.deepEqual([spec.kind, spec.big.text, spec.title], ["question", "+40 pts", "Regular gasoline price in Ohio"]);
});

test("a spectator's links name the Turn and the Question, and carry no Player", () => {
  const m = mount();
  m.sheet.open({ kind: "week" });
  m.$('[data-pr="share-turn"]').click();
  m.all('[data-pr="card"]')[0].querySelector('[data-pr="share-question"]').click();
  assert.deepEqual(m.share.opens.map((o) => o.target.link), [`${ORIGIN}/t/2026-W50`, `${ORIGIN}/t/2026-W50/${BOSTON}`]);
  assert.equal(m.share.opens[0].target.spec(cards).headPoints, null, "the card reads the Baselines");
});

test("a Player with no Forecast in the Turn shares the Turn, not an empty /r/ link", () => {
  const m = mount({ meId: P.cy });
  m.sheet.open({ kind: "week" });
  m.$('[data-pr="share-turn"]').click();
  assert.equal(m.share.opens[0].target.link, `${ORIGIN}/t/2026-W50`);
});

test("a League row's Share asks for that Player's link and card", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "week" });
  m.all('[data-pr="league-row"]').find((r) => r.dataset.id === P.bot).querySelector('[data-pr="share-player"]').click();
  const { target } = m.share.opens[0];
  assert.equal(target.link, `${ORIGIN}/r/${P.bot}/2026-W50`);
  const spec = target.spec(cards);
  assert.deepEqual([spec.who.name, spec.sub, spec.headPoints], ["Bot", "Agent of Ada", "+60 pts"]);
});

test("the links come from the page's own origin", () => {
  const m = mount({ meId: P.ada });
  set("location", { origin: "http://127.0.0.1:9901", pathname: "/", search: "", hash: "" });
  m.sheet.open({ kind: "week" });
  m.$('[data-pr="share-turn"]').click();
  assert.equal(m.share.opens[0].target.link, `http://127.0.0.1:9901/r/${P.ada}/2026-W50`);
});

// --- a week a link pins --------------------------------------------------------------------------------------------

function pin(m, id, over = {}) {
  m.sheet.pinWeek({ week: m.build(id, { self: id === m.meId }), weekPlace: m.weekPlace, stateName: (s) => s, playTurn: "2026-W49", ...over });
}

test("another Player's week names them where it would say you, and Play goes to the open Turn", () => {
  const m = mount({ meId: P.ada });
  pin(m, P.bea, { self: false });
  m.sheet.open({ kind: "week" });
  assert.equal(m.sheet.screen.kind, "week");
  const who = m.text('[data-pr="week-who"]');
  assert.match(who, /Bea/, "it names the Player whose week this is");
  assert.match(who, /Chieftain/, "and the Title they hold");
  assert.doesNotMatch(who, /\byou/i, "where it would say you");
  assert.equal(m.text('[data-pr="week-points"]'), "\u221210 pts");
  const ohio = m.all('[data-pr="card"]')[1].querySelector('[data-pr="week-result"]').textContent;
  assert.match(ohio, /^\u221210 pts/, "a loss, with its sign");
  assert.match(ohio, /\$3\.900/, "the Print");
  assert.match(ohio, /Bea's range 3\.000\u20133\.200 missed/, "Bea's range, not 'your' range, and that it missed");
  assert.match(m.text('[data-pr="changes"]'), /Bea: Settler \u2192 Chieftain/, "a Title change is Bea's, not 'You'");
  assert.ok(!m.text('[data-pr="changes"]').includes("You"));
  const play = m.text('[data-pr="play-next"]');
  assert.match(play, /Turn 2026-W49/, "Play names the open Turn");
  assert.match(play, /Mon 00:00 ET/, "and when it locks");
  assert.equal(m.$('[data-pr="player-title"]').hidden, true, "the header's Title is the visitor's own, not Bea's");
  assert.match(m.text('[data-pr="lock"]'), /^Turn 2026-W50 locked /);
  const rows = m.all('[data-pr="league-row"]');
  assert.equal(rows.length, 3);
  assert.equal(rows.filter((r) => r.textContent.includes("you")).length, 0, "no row is marked as the visitor's");
});

test("a pinned week keeps its Player when the sheet's own week updates, and its Question opens", () => {
  const m = mount({ meId: P.ada });
  pin(m, P.bea, { self: false, expand: OHIO });
  m.sheet.open({ kind: "week" });
  const card = m.all('[data-pr="card"]')[1];
  assert.equal(card.getAttribute("aria-current"), "true");
  assert.equal(card.querySelector('[data-pr="everyone"]').hidden, false, "the linked Question's Everyone's Forecasts is open");
  assert.ok(m.framed.includes(`week:${OHIO}`), "and the map flies to it");
  const mine = card.querySelectorAll('[data-pr="everyone-row"]').find((r) => r.classList.contains("pr-me"));
  assert.ok(mine, "Bea's row is marked");
  assert.equal(mine.querySelector(".pr-badge").textContent, "shared");
  m.sheet.setWeek(m.build(P.ada), { weekPlace: m.weekPlace });
  assert.equal(m.text('[data-pr="week-points"]'), "\u221210 pts", "the release's week does not replace the linked one");
  pin(m, P.bea, { self: false });
  assert.match(m.text('[data-pr="week-who"]'), /Bea/, "a newer model of the same week redraws it in place");
});

test("leaving the pinned week unpins it, hides its places and lets the sheet's own week back", () => {
  let unpinned = 0;
  const m = mount({ meId: P.ada, unpinned: () => (unpinned += 1) });
  pin(m, P.bea, { self: false });
  m.sheet.open({ kind: "week" });
  assert.equal(unpinned, 0);
  m.$('[data-pr="view-turn"]').click();
  assert.equal(unpinned, 1);
  assert.ok(m.hidden.length >= 1, "the places of the linked week left the map");
  m.sheet.go({ kind: "week" });
  assert.equal(m.text('[data-pr="week-points"]'), "+26 pts", "the week is the sheet's own, for the visitor");
  absent(m.$('[data-pr="week-who"]'));
  m.sheet.close();
  assert.equal(unpinned, 1, "nothing is pinned to unpin");
  pin(m, P.bea, { self: false });
  m.sheet.open({ kind: "week" });
  m.sheet.close();
  assert.equal(unpinned, 2, "closing the sheet lets go of the week");
});

test("a pinned week of one's own is the visitor's week, with no 'shared' mark", () => {
  const m = mount({ meId: P.ada });
  pin(m, P.ada);
  m.sheet.open({ kind: "week" });
  absent(m.$('[data-pr="week-who"]'));
  assert.match(m.text('[data-pr="changes"]'), /You: Settler \u2192 Warlord/);
});

test("a pinned week can be asked to open before the sheet is", () => {
  const m = mount();
  pin(m, P.bea, { self: false });
  assert.equal(m.sheet.isOpen, false);
  m.sheet.open({ kind: "week" });
  assert.ok(m.$('[data-pr="week"]'));
  assert.equal(m.sheet.screen.kind, "week");
});

// A Question's link is asked for while the sheet still reads "Loading your Release week", before the session answers. The card
// is asked for once and shows when the first render that has it comes, however many times the week is drawn around it.

function cardOf(m, id) {
  return m.all('[data-pr="card"]').find((c) => c.dataset.id === id);
}

function assertOpened(m, id, why) {
  const card = cardOf(m, id);
  assert.equal(card.getAttribute("aria-current"), "true", `${why}: the card is marked`);
  assert.equal(card.querySelector('[data-pr="everyone"]').hidden, false, `${why}: Everyone's Forecasts is open`);
  assert.ok(m.framed.includes(`week:${id}`), `${why}: the map flies to it`);
}

for (const [who, meId, sessionOf] of [["a signed-in Player", P.ada, session(P.ada)], ["a signed-out visitor", null, SIGNED_OUT]]) {
  test(`a /t/ link to a Question opens its card for ${who} when the session answers after the route`, () => {
    const m = mount({ meId, late: true });
    m.sheet.open({ kind: "week" });
    assert.ok(m.$('[data-pr="week-loading"]'), "the sheet is still loading the week");
    m.sheet.revealCard(OHIO, { expand: true });
    assert.equal(m.framed.length, 0, "nothing to frame yet");
    m.sheet.setSession(sessionOf, []);
    absent(m.$('[data-pr="week-loading"]'));
    assertOpened(m, OHIO, "after the session");
    assert.equal(m.all('[aria-current="true"]').length, 1, "and no other card is marked");
  });

  test(`a /r/ link to a Question opens its card for ${who} when the session republishes the week before the sheet draws it`, () => {
    let m;
    m = mount({ meId, late: true, onSession: () => pin(m, P.bea, { self: false, expand: null }) });
    pin(m, P.bea, { self: false, expand: OHIO });
    m.sheet.open({ kind: "week" });
    assert.ok(m.$('[data-pr="week-loading"]'), "the sheet is still loading the week");
    m.sheet.setSession(sessionOf, []);
    absent(m.$('[data-pr="week-loading"]'));
    assertOpened(m, OHIO, "after the session");
    assert.match(m.text('[data-pr="week-who"]'), /Bea/);
  });
}

test("the card a link asked for opens once: the visitor's own closing of it is not undone by a later draw", () => {
  const m = mount({ meId: P.ada, late: true });
  m.sheet.open({ kind: "week" });
  m.sheet.revealCard(OHIO, { expand: true });
  m.sheet.setSession(session(P.ada), []);
  cardOf(m, OHIO).querySelector('[data-pr="everyone-toggle"]').click();
  assert.equal(cardOf(m, OHIO).querySelector('[data-pr="everyone"]').hidden, true);
  m.sheet.setWeek(m.build(P.ada), { weekPlace: m.weekPlace });
  assert.equal(cardOf(m, OHIO).querySelector('[data-pr="everyone"]').hidden, true, "a newer week does not open it again");
  m.sheet.go({ kind: "week" });
  assert.equal(m.all('[aria-current="true"]').length, 0, "a week drawn afresh marks no card: the request was spent");
  assert.equal(cardOf(m, OHIO).querySelector('[data-pr="everyone"]').hidden, true);
});

test("a card asked for and not yet shown is dropped when the visitor leaves the week", () => {
  const m = mount({ meId: P.ada, late: true });
  m.sheet.open({ kind: "week" });
  m.sheet.revealCard(OHIO, { expand: true });
  m.sheet.go({ kind: "q", i: 0 });
  m.sheet.setSession(session(P.ada), []);
  m.sheet.go({ kind: "week" });
  absent(m.$('[data-pr="card"][aria-current]'), "no card is marked");
  assert.equal(cardOf(m, OHIO).querySelector('[data-pr="everyone"]').hidden, true);
  assert.equal(m.framed.includes(`week:${OHIO}`), false);
});

// --- the strip on a deep-linked Question ----------------------------------------------------------------------------

test("a link to a Question shows the first-visit strip there, and any other Question does not", () => {
  const m = mount();
  m.sheet.open({ kind: "q", i: 2 }, { entry: true });
  assert.ok(m.$('[data-pr="strip"]'), "a visitor who lands on Question 3 meets the strip");
  m.sheet.go({ kind: "q", i: 1 });
  absent(m.$('[data-pr="strip"]'), "the strip stays with the Question the link named");
  m.sheet.go({ kind: "q", i: 0 });
  assert.ok(m.$('[data-pr="strip"]'), "and with Question 1");
  m.sheet.close();
  const plain = mount();
  plain.sheet.open({ kind: "q", i: 2 });
  absent(plain.$('[data-pr="strip"]'), "a Question opened another way has no strip");
});

// --- the reminder offer --------------------------------------------------------------------------------------------

const draftOne = (m, i, median = 3.5) => m.drafts.set(m.model.questions[i].id, { median, low: null, high: null });
const OFFERED_KEY = "predict:remind";
const OFFERED = JSON.stringify({ v: 1, offered: true });

test("a Player's first saved Turn offers the reminders once, under the rows, and a second save does not", async () => {
  const storage = recordingStorage();
  const m = mount({ remind: createRemind({ storage }) });
  m.sheet.setSession(NEW_PLAYER, []);
  draftOne(m, 0);
  m.sheet.open({ kind: "review" });
  absent(m.$('[data-pr="remind"]'), "nothing is offered before a save");
  m.$('[data-pr="save"]').click();
  await settle();
  assert.equal(m.api.named("saveForecast").length, 1);
  assert.equal(m.$('[data-pr="remind"]').querySelector("h3").textContent, OFFER_TEXT);
  assert.equal(m.$('[data-pr="remind-webcal"]').getAttribute("href"), `webcal://usgame.test${"/data/game/locks.ics"}`);
  assert.equal(m.$('[data-pr="remind-atom"]').getAttribute("href"), `${ORIGIN}/data/game/feed.xml`);
  assert.ok(m.$('[data-pr="remind-google"]'));
  draftOne(m, 1);
  m.sheet.go({ kind: "review" });
  m.$('[data-pr="save"]').click();
  await settle();
  assert.equal(m.api.named("saveForecast").length, 2);
  absent(m.$('[data-pr="remind"]'), "the second save does not ask again");
  assert.equal(storage.getItem(OFFERED_KEY), OFFERED, "and the device remembers that it asked");
});

test("a Player's first save from a Question in the bar offers the reminders once, on Review, and a later save does not", async () => {
  const storage = recordingStorage();
  const m = mount({ remind: createRemind({ storage }) });
  m.sheet.setSession(NEW_PLAYER, []);
  draftOne(m, 0);
  draftOne(m, 1);
  m.sheet.open({ kind: "q", i: 1 });
  m.$('[data-pr="save"]').click();
  await settle();
  assert.equal(m.api.named("saveForecast").length, 2);
  absent(m.$('[data-pr="remind"]'), "a Question has nowhere to show it");
  m.sheet.go({ kind: "review" });
  assert.equal(m.$('[data-pr="remind"]').querySelector("h3").textContent, OFFER_TEXT);
  m.sheet.go({ kind: "q", i: 0 });
  m.sheet.go({ kind: "review" });
  absent(m.$('[data-pr="remind"]'), "it was shown once");
  draftOne(m, 2);
  m.sheet.go({ kind: "q", i: 2 });
  m.$('[data-pr="save"]').click();
  await settle();
  m.sheet.go({ kind: "review" });
  absent(m.$('[data-pr="remind"]'), "a later save does not bring it back");
  assert.equal(storage.getItem(OFFERED_KEY), OFFERED);
});

test("a first save from a Question and a second from another Question still offer the reminders on the next Review, once", async () => {
  const storage = recordingStorage();
  const m = mount({ remind: createRemind({ storage }) });
  m.sheet.setSession(NEW_PLAYER, []);
  draftOne(m, 0);
  draftOne(m, 1);
  m.sheet.open({ kind: "q", i: 1 });
  m.$('[data-pr="save"]').click();
  await settle();
  draftOne(m, 2);
  m.sheet.go({ kind: "q", i: 2 });
  m.$('[data-pr="save"]').click();
  await settle();
  assert.equal(m.api.named("saveForecast").length, 3);
  absent(m.$('[data-pr="remind"]'), "no Question shows it");
  assert.notEqual(storage.getItem(OFFERED_KEY), OFFERED, "nothing has shown it yet, so the device is not marked");
  m.sheet.go({ kind: "review" });
  assert.equal(m.$('[data-pr="remind"]').querySelector("h3").textContent, OFFER_TEXT);
  assert.equal(storage.getItem(OFFERED_KEY), OFFERED);
});

test("a first save from a Question, then a reload before Review, still offers the reminders on Review, once", async () => {
  const storage = recordingStorage();
  const first = mount({ remind: createRemind({ storage }) });
  first.sheet.setSession(NEW_PLAYER, []);
  draftOne(first, 2);
  first.sheet.open({ kind: "q", i: 2 });
  first.$('[data-pr="save"]').click();
  await settle();
  absent(first.$('[data-pr="remind"]'));
  const reloaded = mount({ remind: createRemind({ storage }) });
  reloaded.sheet.setSession({ ...NEW_PLAYER, hasSavedForecast: true }, []);
  reloaded.sheet.open({ kind: "review" });
  assert.equal(reloaded.$('[data-pr="remind"]').querySelector("h3").textContent, OFFER_TEXT);
  const again = mount({ remind: createRemind({ storage }) });
  again.sheet.setSession({ ...NEW_PLAYER, hasSavedForecast: true }, []);
  again.sheet.open({ kind: "review" });
  absent(again.$('[data-pr="remind"]'), "a second reload does not show it again");
});

test("once Review has shown the offer, leaving and reopening Review, a later save and a reload never show it again", async () => {
  const storage = recordingStorage();
  const m = mount({ remind: createRemind({ storage }) });
  m.sheet.setSession(NEW_PLAYER, []);
  draftOne(m, 0);
  m.sheet.open({ kind: "q", i: 0 });
  m.$('[data-pr="save"]').click();
  await settle();
  m.sheet.go({ kind: "review" });
  assert.ok(m.$('[data-pr="remind"]'), "shown the first time Review renders");
  m.sheet.go({ kind: "q", i: 1 });
  m.sheet.go({ kind: "review" });
  absent(m.$('[data-pr="remind"]'), "reopening Review");
  draftOne(m, 1);
  m.sheet.go({ kind: "review" });
  m.$('[data-pr="save"]').click();
  await settle();
  absent(m.$('[data-pr="remind"]'), "a later save from Review");
  draftOne(m, 2);
  m.sheet.go({ kind: "q", i: 1 });
  m.$('[data-pr="save"]').click();
  await settle();
  m.sheet.go({ kind: "review" });
  absent(m.$('[data-pr="remind"]'), "a later save from a Question");
  const reloaded = mount({ remind: createRemind({ storage }) });
  reloaded.sheet.setSession({ ...NEW_PLAYER, hasSavedForecast: true }, []);
  reloaded.sheet.open({ kind: "review" });
  absent(reloaded.$('[data-pr="remind"]'), "a reload");
});

test("a Player who had saved before earns nothing from a save on a Question, and no later Review offers the reminders", async () => {
  const storage = recordingStorage();
  const m = mount({ remind: createRemind({ storage }) });
  m.sheet.setSession({ ...NEW_PLAYER, hasSavedForecast: true }, []);
  draftOne(m, 1);
  m.sheet.open({ kind: "q", i: 1 });
  m.$('[data-pr="save"]').click();
  await settle();
  assert.equal(m.api.named("saveForecast").length, 1);
  m.sheet.go({ kind: "review" });
  absent(m.$('[data-pr="remind"]'));
  const reloaded = mount({ remind: createRemind({ storage }) });
  reloaded.sheet.setSession({ ...NEW_PLAYER, hasSavedForecast: true }, []);
  reloaded.sheet.open({ kind: "review" });
  absent(reloaded.$('[data-pr="remind"]'));
  assert.equal(storage.written.length, 0, "nothing is stored for them");
});

test("a device that was offered the reminders is not offered them again by another Player's first save", async () => {
  const storage = recordingStorage();
  storage.setItem(OFFERED_KEY, OFFERED);
  const m = mount({ remind: createRemind({ storage }) });
  m.sheet.setSession(NEW_PLAYER, []);
  draftOne(m, 0);
  m.sheet.open({ kind: "review" });
  m.$('[data-pr="save"]').click();
  await settle();
  absent(m.$('[data-pr="remind"]'));
});

test("a Player who has saved before is not offered the reminders, and a save that failed offers nothing", async () => {
  const storage = recordingStorage();
  const returning = mount({ remind: createRemind({ storage }) });
  returning.sheet.setSession({ ...NEW_PLAYER, hasSavedForecast: true }, []);
  draftOne(returning, 0);
  returning.sheet.open({ kind: "review" });
  returning.$('[data-pr="save"]').click();
  await settle();
  absent(returning.$('[data-pr="remind"]'));
  assert.equal(storage.written.length, 0, "and the offer is kept for a Player who has not saved yet");
  const failing = mount({ remind: createRemind({ storage }), api: recordingApi({ saveForecast: () => ({ ok: false, status: 500, error: "server" }) }) });
  failing.sheet.setSession(NEW_PLAYER, []);
  draftOne(failing, 0);
  failing.sheet.open({ kind: "review" });
  failing.$('[data-pr="save"]').click();
  await settle();
  absent(failing.$('[data-pr="remind"]'));
  assert.equal(storage.written.length, 0);
});

test("saying no, or leaving Review, takes the offer away for good", async () => {
  const m = mount({ remind: createRemind({ storage: recordingStorage() }) });
  m.sheet.setSession(NEW_PLAYER, []);
  draftOne(m, 0);
  m.sheet.open({ kind: "review" });
  m.$('[data-pr="save"]').click();
  await settle();
  m.$('[data-pr="remind-dismiss"]').click();
  absent(m.$('[data-pr="remind"]'));
  assert.equal(m.sheet.screen.kind, "review");
  const left = mount({ remind: createRemind({ storage: recordingStorage() }) });
  left.sheet.setSession(NEW_PLAYER, []);
  draftOne(left, 0);
  left.sheet.open({ kind: "review" });
  left.$('[data-pr="save"]').click();
  await settle();
  assert.ok(left.$('[data-pr="remind"]'));
  left.$('[data-pr="row"]').click();
  left.sheet.go({ kind: "review" });
  absent(left.$('[data-pr="remind"]'));
});

test("a sheet with no reminder offer never makes one", async () => {
  const m = mount();
  m.sheet.setSession(NEW_PLAYER, []);
  draftOne(m, 0);
  m.sheet.open({ kind: "review" });
  m.$('[data-pr="save"]').click();
  await settle();
  absent(m.$('[data-pr="remind"]'));
});

test("the same links sit in Rules and on the Player's own Release week, and not on a shared one", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "rules" });
  assert.equal(m.$('[data-pr="remind-rules"]').querySelectorAll("a").length, 3);
  m.sheet.open({ kind: "week" });
  assert.equal(m.$('[data-pr="week-summary"]').querySelector('[data-pr="remind-line"]').querySelectorAll("a").length, 3);
  const shared = mount({ meId: P.ada });
  pin(shared, P.bea, { self: false });
  shared.sheet.open({ kind: "week" });
  absent(shared.$('[data-pr="remind-line"]'), "Bea's record is not the visitor's to subscribe from");
  const spectator = mount();
  spectator.sheet.open({ kind: "week" });
  absent(spectator.$('[data-pr="remind-line"]'), "nor does a spectator have a record yet");
});

// --- a Scenario's Share --------------------------------------------------------------------------------------------

const SCENARIOS = new URL("../../../data/game/scenarios/", import.meta.url);
const WARM = JSON.parse(readFileSync(new URL("warmup-2019.json", SCENARIOS), "utf8"));

function reveal({ share }) {
  const doc = createDocument();
  set("document", doc);
  set("location", { origin: ORIGIN, pathname: "/", search: "", hash: "" });
  set("history", { state: null, pushState() {}, replaceState() {} });
  set("localStorage", recordingStorage());
  set("sessionStorage", recordingStorage());
  const dock = doc.createElement("div");
  doc.body.appendChild(dock);
  const app = { mode: null, setMode() {}, ui: { dock: () => dock, undock: () => dock.replaceChildren() } };
  const scenario = createPlay(normalizeScenario(WARM));
  const sheet = createSheet({
    app, model: scenario.model, drafts: createScenarioDrafts(scenario), place: { frame() {}, show() {}, hide() {} }, coach: createCoach({ storage: recordingStorage() }),
    api: recordingApi(), scenario, scenarios: { index: async () => null, results: createResults({ storage: recordingStorage() }) }, share,
  });
  sheet.open({ kind: "q", i: 0 });
  for (let i = 0; i < scenario.model.questions.length; i++) {
    const f = dock.querySelector('[data-pr="field-median"]');
    f.enter("4.3");
    f.blur();
    dock.querySelector('[data-pr="next"]').click();
  }
  dock.querySelector('[data-pr="reveal"]').click();
  return { dock, scenario, $: (s) => dock.querySelector(s) };
}

test("a Scenario's result offers Share, with a practice card and a link that opens the Scenario", () => {
  const share = fakeShare();
  const m = reveal({ share });
  m.$('[data-pr="share-scenario"]').click();
  const { target } = share.opens[0];
  assert.equal(target.link, `${ORIGIN}/#scenario=warmup-2019`);
  assert.ok(!target.link.includes("/r/") && !target.link.includes("/t/"), "a Scenario never links to a Player's results");
  assert.equal(target.fileName, "scenario-warmup-2019.png");
  const spec = target.spec(cards);
  assert.equal(spec.stamp, "Scenario \u00b7 practice");
  assert.equal(spec.bars.length, m.scenario.model.questions.length);
  absent(reveal({ share: null }).$('[data-pr="share-scenario"]'), "no popover, no button");
});
