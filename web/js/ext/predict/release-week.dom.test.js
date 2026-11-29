import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createCoach } from "./coach.js";
import { createSheet, screenFromHash, screenToHash } from "./sheet.js";
import { createResults } from "./scenarios.js";
import {
  AFTER_PRINT, BEFORE_PRINT, createDocument, draftBook, LOCK, NOW, recordingApi, recordingStorage, turnOf, WEEK_PLAYER as P, weekFiles,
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

const X = "<img src=x onerror=window.__xss=1>";
const session = (id, name = "Ada") => ({ player: { id, kind: "human", name }, signedIn: true, hasSavedForecast: true });
const SIGNED_OUT = { player: null, signedIn: false, hasSavedForecast: false };

/**
 * The real sheet over a fake document, with Release week of 2026-W50 set on it. The session has answered, as signed out
 * or as `meId`, unless `late`: then it has not, and answering it later rebuilds the week for the Player as the runtime does.
 */
function mount({ meId = null, now = AFTER_PRINT, files = weekFiles(), clock = NOW, late = false } = {}) {
  const doc = createDocument();
  set("document", doc);
  set("location", { pathname: "/", search: "", hash: "" });
  set("history", { state: null, pushState() {}, replaceState() {} });
  set("localStorage", recordingStorage());
  set("sessionStorage", recordingStorage());
  const dock = doc.createElement("div");
  doc.body.appendChild(dock);
  const app = { mode: null, setMode() {}, ui: { dock: () => dock, undock: () => dock.replaceChildren() } };
  const framed = [];
  const shown = [];
  const place = { frame: (q) => framed.push(q.id), show: () => shown.push("turn"), hide() {} };
  const weekPlace = { frame: (q) => framed.push(q.id), show: () => shown.push("week"), hide() {} };
  const t = { now: clock };
  const sheet = createSheet({
    app, model: turnOf(), drafts: draftBook(), place, coach: createCoach({ storage: recordingStorage() }), api: recordingApi(),
    scenarios: { index: async () => null, results: createResults({ storage: recordingStorage() }) }, now: () => t.now,
    onSession: () => late && sheet.setWeek(build(sheet.session.player?.id ?? null)),
  });
  const build = (id = meId, at = now) => buildWeek({ files, meId: id, now: at, stateName: (s) => ({ OH: "Ohio" })[s] ?? s });
  if (!late) sheet.setSession(meId ? session(meId) : SIGNED_OUT, []);
  sheet.setWeek(build(late ? null : meId), { weekPlace });
  const $ = (selector) => dock.querySelector(selector);
  const all = (selector) => dock.querySelectorAll(selector);
  return { doc, dock, sheet, place, weekPlace, framed, shown, t, build, $, all, text: (s) => $(s)?.textContent ?? null, answer: (id) => sheet.setSession(id ? session(id) : SIGNED_OUT, []) };
}

test("the header offers the open Turn and Last Turn · Release week, and the second opens the week", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "q", i: 0 });
  assert.equal(m.$('[data-pr="views"]').hidden, false);
  assert.equal(m.text('[data-pr="view-week"]'), "Last Turn \u00b7 Release week");
  assert.equal(m.$('[data-pr="view-turn"]').getAttribute("aria-pressed"), "true");
  assert.ok(m.$('[data-pr="week"]') === null, "the landing view is the open Turn");
  m.$('[data-pr="view-week"]').click();
  assert.ok(m.$('[data-pr="week"]'));
  assert.equal(m.$('[data-pr="view-week"]').getAttribute("aria-pressed"), "true");
  assert.equal(m.$(".pr-dots").hidden, true, "the open Turn's progress dots are not about this week");
  assert.match(m.text('[data-pr="lock"]'), /^Turn 2026-W50 locked /);
  m.$('[data-pr="view-turn"]').click();
  assert.ok(m.$('[data-pr="week"]') === null);
  assert.ok(m.$('[data-pr="question"]'));
});

test("a Turn with no Release week shows no switch and falls back to Question 1 for a week link", () => {
  const m = mount();
  m.sheet.setWeek(null);
  m.sheet.open({ kind: "week" });
  assert.equal(m.$('[data-pr="views"]').hidden, true);
  assert.equal(m.sheet.screen.kind, "q");
});

test("Release week shows the summary, one landed section, one pending section and the League", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "week" });
  assert.equal(m.text('[data-pr="week-points"]'), "+26 pts", "25.5 rounds away from zero");
  assert.equal(m.$('[data-pr="week-points"]').dataset.sign, "pos");
  assert.match(m.text('[data-pr="week-counts"]'), /2 of 3 settled/);
  assert.match(m.text('[data-pr="week-counts"]'), /ranges caught 1 of 2 \(aim 80%\)/);
  assert.match(m.text('[data-pr="golden-line"]'), /Golden age \u00b7 3 Turns in a row/);
  assert.deepEqual(m.all('[data-pr="release"]').map((r) => r.dataset.state), ["landed", "pending"]);
  assert.match(m.text('[data-pr="release-state"]'), /^landed$/);
  assert.deepEqual(m.all('[data-pr="card"]').map((c) => c.dataset.state), ["landed", "landed", "pending"]);
  assert.ok(m.$('[data-pr="league"]'));
  assert.deepEqual(m.all('[data-pr="baseline"]').map((r) => r.dataset.id), ["naive", "spread"]);
  assert.match(m.text('[data-pr="changes"]'), /You: Settler \u2192 Warlord/);
});

test("the Player's Title shows in the sheet header", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "q", i: 0 });
  assert.equal(m.text('[data-pr="player-title"]'), "Title \u00b7 Warlord");
  assert.equal(m.$('[data-pr="player-title"]').hidden, false);
  const out = mount();
  out.sheet.open({ kind: "q", i: 0 });
  assert.equal(out.$('[data-pr="player-title"]').hidden, true, "a visitor who is not a Player has no Title");
});

test("a card's line leads with the viewer's Points and a caught Print can lose", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "week" });
  const boston = m.all('[data-pr="card"]')[0];
  const line = boston.querySelector('[data-pr="week-result"]');
  assert.match(line.textContent, /^\u221215 pts\b/, "a loss opens the line, though the range caught the Print");
  assert.match(line.textContent, /caught/);
  assert.doesNotMatch(line.textContent, /missed/);
  assert.ok(line.textContent.includes("$3.000") && line.textContent.includes("2.900\u20133.100"), "the Print and the viewer's range are on it");
  assert.equal(line.dataset.sign, "neg");
  const oh = m.all('[data-pr="card"]')[1].querySelector('[data-pr="week-result"]');
  assert.match(oh.textContent, /^\+40 pts\b/);
  assert.match(oh.textContent, /missed/);
  assert.doesNotMatch(oh.textContent, /caught/);
  assert.equal(oh.dataset.sign, "pos");
  assert.ok(boston.querySelector('[data-pr="spark-print"]'), "a landed card draws its Print");
  assert.ok(boston.querySelector('[data-pr="spark-range"]'), "and the viewer's range");
});

test("a spectator reads no 'your range' row and no personal summary", () => {
  for (const meId of [null, P.cy]) {
    const m = mount({ meId });
    m.sheet.open({ kind: "week" });
    assert.ok(m.$('[data-pr="week-points"]') === null);
    assert.ok(m.$('[data-pr="week-spectator"]'));
    assert.equal(m.dock.textContent.includes("your range"), false);
    assert.equal(m.dock.textContent.includes("your Forecast"), false);
    assert.equal(m.all('[data-pr="spark-range"]').length, 0);
    const line = m.all('[data-pr="week-result"]')[0].textContent;
    assert.ok(line.includes("$3.000") && line.includes("Naive") && line.includes("Spread"), "a spectator reads the Print and the Baselines");
    assert.match(line, /\+50 pts$/, "and the Spread's Points");
    assert.equal(/your/i.test(line), false);
  }
});

test("before a Release the card has no Print in its text, its line or its sparkline", () => {
  const m = mount({ meId: P.ada, now: BEFORE_PRINT });
  m.sheet.setWeek(m.build(P.ada, BEFORE_PRINT));
  m.sheet.open({ kind: "week" });
  assert.deepEqual(m.all('[data-pr="release"]').map((r) => r.dataset.state), ["pending", "pending"]);
  assert.equal(m.all('[data-pr="spark-print"]').length, 0);
  assert.equal(m.dock.textContent.includes("3.900"), false, "Ohio's Print is in the files and nowhere on the page");
  const pending = m.all('[data-pr="week-result"]')[0];
  assert.match(pending.textContent, /^Pending\b/);
  assert.ok(pending.textContent.includes("Tue 8 Dec 10:00 ET"), "it says when the Print is due");
  assert.equal(m.text('[data-pr="week-points"]'), "0 pts");
});

test("a click on a card flies the map to its place and marks the card", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "week" });
  m.all('[data-pr="card"]')[0].querySelector('[data-pr="card-fly"]').click();
  assert.deepEqual(m.framed, ["EIA-BOSTON/2026-12-07"]);
  assert.equal(m.all('[data-pr="card"]')[0].getAttribute("aria-current"), "true");
  m.all('[data-pr="card"]')[1].querySelector('[data-pr="week-result"]').click();
  assert.deepEqual(m.framed, ["EIA-BOSTON/2026-12-07", "EIA-OH/2026-12-07"], "the whole card is the target");
  assert.equal(m.all('[data-pr="card"]')[0].getAttribute("aria-current"), null);
});

test("Everyone's Forecasts open on demand with each rationale, and stay open when a Print lands", () => {
  const m = mount({ meId: P.ada, now: BEFORE_PRINT });
  m.sheet.setWeek(m.build(P.ada, BEFORE_PRINT));
  m.sheet.open({ kind: "week" });
  const toggle = () => m.all('[data-pr="card"]')[0].querySelector('[data-pr="everyone-toggle"]');
  assert.equal(toggle().getAttribute("aria-expanded"), "false");
  assert.equal(m.all('[data-pr="everyone-row"]').length, 0, "nothing is drawn until it opens");
  toggle().click();
  assert.equal(toggle().getAttribute("aria-expanded"), "true");
  assert.match(m.text('[data-pr="rationale"]'), /Gas moves slowly\./);
  assert.equal(m.all('[data-pr="everyone-row"]').length, 4, "Naive, Spread, Bot and Ada");
  m.sheet.setWeek(m.build(P.ada, AFTER_PRINT));
  assert.equal(toggle().getAttribute("aria-expanded"), "true", "a newer model keeps the card open");
  assert.match(m.all('[data-pr="everyone-row"]')[2].textContent, /Bot[\s\S]*Agent of Ada[\s\S]*\+60 pts/);
  toggle().click();
  assert.equal(m.all('[data-pr="everyone-row"]').length, 0);
});

test("a name, an owner, a model and a rationale from the dump never become markup", () => {
  const files = weekFiles();
  files.dump.forecasts[2] = { ...files.dump.forecasts[2], rationale: X, model: X };
  files.league.players[0] = { ...files.league.players[0], name: X, owner: X };
  const m = mount({ meId: P.ada, files });
  m.sheet.open({ kind: "week" });
  m.all('[data-pr="card"]')[0].querySelector('[data-pr="everyone-toggle"]').click();
  assert.equal(m.dock.querySelectorAll("img").length, 0);
  assert.ok(m.dock.textContent.includes(X), "the text is there, as text");
});

test("a league.json of {} still opens Release week and its League block, under every filter", () => {
  const files = { ...weekFiles(), league: {} };
  const m = mount({ meId: P.ada, files });
  m.sheet.open({ kind: "week" });
  assert.equal(m.all('[data-pr="card"]').length > 0, true);
  for (const f of ["all", "human", "agent"]) {
    m.$(`[data-filter="${f}"]`).click();
    assert.ok(m.$('[data-pr="league-empty"]'), `an empty League reads as empty under ${f}`);
  }
});

test("a hostile Player name stays text in the League, the changes, the Everyone's rows and a Governor's tooltip, under every filter", () => {
  const files = weekFiles();
  files.league.players = files.league.players.map((p) => ({ ...p, name: `${X}${p.name}`, governs: p.id === P.bea ? ["OH"] : [] }));
  files.changes.titles = [{ player: P.bea, from: "Settler", to: "Chieftain" }];
  files.changes.governors = [{ state: "OH", player: P.bea, from: null }];
  const m = mount({ meId: P.ada, files });
  m.sheet.setWeek(m.build(), { weekPlace: m.weekPlace, stateName: () => X });
  m.sheet.open({ kind: "week" });
  m.all('[data-pr="card"]').forEach((c) => c.querySelector('[data-pr="everyone-toggle"]').click());
  for (const f of ["all", "human", "agent"]) {
    m.$(`[data-filter="${f}"]`).click();
    assert.equal(m.dock.querySelectorAll("img").length, 0, `no element was made from a name under ${f}`);
  }
  m.$('[data-filter="all"]').click();
  assert.ok(m.text('[data-pr="changes"]').includes(X), "the change lines carry the name as text");
  assert.equal(m.$('[data-pr="governor"]').getAttribute("title"), X, "a tooltip holds the characters as an attribute value, not markup");
  assert.ok(m.dock.textContent.includes(`${X}Bea`));
});

test("the League filters keep Humans and Agents apart and show an Agent's owner", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "week" });
  const kinds = () => m.all('[data-pr="league-row"]').map((r) => r.dataset.kind);
  assert.deepEqual(kinds(), ["agent", "human", "human"]);
  m.$('[data-filter="human"]').click();
  assert.deepEqual(kinds(), ["human", "human"]);
  m.$('[data-filter="agent"]').click();
  assert.deepEqual(kinds(), ["agent"]);
  assert.equal(m.text('[data-pr="owner"]'), "owner Ada");
  assert.equal(m.all('[data-pr="baseline"]').length, 0);
  m.$('[data-filter="all"]').click();
  assert.equal(m.all('[data-pr="baseline"]').length, 2);
});

test("a map click on a place of Release week lands on that Question's card", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "week" });
  m.sheet.revealCard("EIA-OH/2026-12-07");
  assert.equal(m.all('[data-pr="card"]')[1].getAttribute("aria-current"), "true");
});

test("the Play button names the next Turn and takes the visitor to Question 1", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "week" });
  assert.equal(m.text('[data-pr="play-next"]'), "Play Turn 2026-W51 \u00b7 locks Mon 00:00 ET");
  m.$('[data-pr="play-next"]').click();
  assert.equal(m.sheet.screen.kind, "q");
  assert.ok(m.$('[data-pr="question"]'));
});

test("a Turn that has locked and has no next Turn yet shows its Release week, with Play waiting", () => {
  const m = mount({ meId: P.ada, clock: LOCK + 1 });
  m.sheet.open({ kind: "q", i: 0 });
  assert.equal(m.sheet.screen.kind, "week", "a locked Turn lands on its Release week");
  assert.equal(m.$('[data-pr="views"]').hidden, true, "there is no open Turn to switch to");
  assert.equal(m.$('[data-pr="play-next"]').getAttribute("aria-disabled"), "true");
  m.$('[data-pr="play-next"]').click();
  assert.equal(m.sheet.screen.kind, "week", "Play does nothing until the next Turn opens");
});

test("a Turn that has locked and has no Release week yet keeps the locked screen, and the week replaces it when it arrives", () => {
  const m = mount({ meId: P.ada, clock: LOCK + 1 });
  m.sheet.setWeek(null);
  m.sheet.open({ kind: "q", i: 0 });
  assert.ok(m.$('[data-pr="locked"]'));
  m.sheet.setWeek(m.build(), { weekPlace: m.weekPlace });
  assert.equal(m.sheet.screen.kind, "week");
});

test("the map shows the places of the screen: the open Turn's, then the week's", () => {
  const m = mount({ meId: P.ada });
  m.sheet.open({ kind: "q", i: 0 });
  assert.equal(m.shown.at(-1), "turn");
  m.sheet.go({ kind: "week" });
  assert.equal(m.shown.at(-1), "week");
  m.sheet.go({ kind: "q", i: 1 });
  assert.equal(m.shown.at(-1), "turn");
});

test("the hash names Release week", () => {
  assert.equal(screenToHash({ kind: "week" }), "week");
  assert.deepEqual(screenFromHash("week", 10), { kind: "week" });
});

/** `n` more Players, each with a Forecast and a Score on Boston, so the League and Boston's Everyone's Forecasts run to a second page. */
function crowd(files, n) {
  for (let k = 0; k < n; k++) {
    const id = `99999999-${String(k).padStart(4, "0")}`;
    files.league.players.push({ ...files.league.players[2], id, name: `Crowd ${k}`, rank: 4 + k, governs: [] });
    files.dump.forecasts.push({ ...files.dump.forecasts[0], player: id });
    files.scores.players[id] = { n: 1, points: k, skips: [], forecasts: { "EIA-BOSTON/2026-12-07": { low: 2.9, median: 3.0, high: 3.1, score: 0.1, points: k } } };
  }
  return files;
}

/** A visitor on `el` with the keyboard: Enter or Space on a button is a click, on the element that has focus. */
const operate = (el) => {
  el.focus();
  el.click();
};
const focusOn = (m, pr, extra = {}) => {
  const el = m.doc.activeElement;
  return Boolean(el?.isConnected && el.dataset.pr === pr && Object.entries(extra).every(([k, v]) => el.dataset[k] === v));
};

test("Enter on the Everyone toggle, a League filter, or a Show more leaves focus on that control after the repaint", () => {
  const m = mount({ meId: P.ada, files: crowd(weekFiles(), 60) });
  m.sheet.open({ kind: "week" });
  const boston = () => m.all('[data-pr="card"]')[0];
  operate(boston().querySelector('[data-pr="everyone-toggle"]'));
  assert.ok(focusOn(m, "everyone-toggle"), "the toggle that opened the list keeps focus");
  assert.equal(m.doc.activeElement.closest('[data-pr="card"]').dataset.id, "EIA-BOSTON/2026-12-07");
  operate(boston().querySelector('[data-pr="everyone-more"]'));
  assert.ok(focusOn(m, "everyone-more"), "Show more keeps focus on the button that is still there");
  operate(boston().querySelector('[data-pr="everyone-more"]'));
  assert.equal(boston().querySelector('[data-pr="everyone-more"]'), null, "the last page has no more button");
  assert.ok(focusOn(m, "everyone-toggle"), "and focus falls back to the card's toggle, not the page");
  operate(boston().querySelector('[data-pr="everyone-toggle"]'));
  assert.ok(focusOn(m, "everyone-toggle"), "closing keeps focus too");
  operate(m.$('[data-pr="league-filter"][data-filter="human"]'));
  assert.ok(focusOn(m, "league-filter", { filter: "human" }), "the League filter keeps focus, on the same filter");
  operate(m.$('[data-pr="league-more"]'));
  assert.ok(focusOn(m, "league-more"), "the League's Show more keeps focus");
  operate(m.$('[data-pr="league-more"]'));
  assert.equal(m.$('[data-pr="league-more"]'), null);
  assert.ok(focusOn(m, "league-filter", { filter: "human" }), "when the League has no more pages, focus goes to its filter");
});

test("a newer week redrawn under the focus keeps focus on the control, and a click elsewhere takes none", () => {
  const m = mount({ meId: P.ada, now: BEFORE_PRINT });
  m.sheet.setWeek(m.build(P.ada, BEFORE_PRINT));
  m.sheet.open({ kind: "week" });
  const toggle = m.all('[data-pr="card"]')[1].querySelector('[data-pr="everyone-toggle"]');
  toggle.focus();
  m.sheet.setWeek(m.build(P.ada, AFTER_PRINT));
  assert.ok(focusOn(m, "everyone-toggle"), "a Print landing repaints the sheet and the toggle keeps focus");
  assert.equal(m.doc.activeElement.closest('[data-pr="card"]').dataset.id, "EIA-OH/2026-12-07", "on the same card");
  m.$("h2").focus();
  m.sheet.setWeek(m.build(P.ada, AFTER_PRINT));
  assert.ok(m.doc.activeElement.isConnected && m.doc.activeElement === m.$("h2"), "the heading the sheet focused on opening keeps focus when the minute's poll redraws");
  const outside = m.doc.createElement("input");
  m.doc.body.appendChild(outside);
  outside.focus();
  m.sheet.setWeek(m.build(P.ada, AFTER_PRINT));
  assert.equal(m.doc.activeElement, outside, "focus that was outside the sheet is left where it was");
});

test("a deep link to Release week says it is loading until the session answers, then shows the Player's own week and never the spectator text", () => {
  const m = mount({ meId: P.ada, late: true });
  m.sheet.open({ kind: "week" }, { focus: true });
  assert.equal(m.sheet.screen.kind, "week");
  assert.ok(m.$('[data-pr="week-loading"]'), "the screen is a neutral loading state");
  assert.match(m.text('[data-pr="week-loading"]'), /Loading your Release week/);
  assert.equal(m.dock.textContent.includes("You had no Forecast"), false, "no spectator text while the session is unknown");
  assert.equal(m.all('[data-pr="card"]').length, 0);
  assert.ok(m.doc.activeElement?.isConnected, "the keyboard keeps a place");
  m.sheet.setWeek(m.build(null));
  assert.ok(m.$('[data-pr="week-loading"]'), "a poll while the session is pending draws no week either");
  m.answer(P.ada);
  assert.equal(m.$('[data-pr="week-loading"]'), null);
  assert.equal(m.$('[data-pr="week-spectator"]'), null);
  assert.equal(m.text('[data-pr="week-points"]'), "+26 pts", "Ada's own 25.5 Points");
  assert.equal(m.all('[data-pr="card"]').length, 3);
  assert.ok(m.doc.activeElement?.isConnected && m.dock.contains(m.doc.activeElement), "focus stays in the sheet");
});

test("a visitor the session says is signed out gets the spectator week once it answers", () => {
  const m = mount({ meId: null, late: true });
  m.sheet.open({ kind: "week" });
  assert.ok(m.$('[data-pr="week-loading"]'));
  m.answer(null);
  assert.ok(m.$('[data-pr="week-spectator"]'));
  assert.equal(m.$('[data-pr="week-loading"]'), null);
});
