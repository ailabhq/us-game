// The Scenario sheet's own wiring, run through the real sheet over the fake document: Review, Reveal, the record, Replay,
// the clock, and what a Scenario must never touch. The scoring maths are tested in scoring.test.js and scenarios.test.js.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { refusalText } from "./account.js";
import { createCoach } from "./coach.js";
import { normalizeScenario } from "./data.js";
import { createPlay, createResults, createScenarioDrafts, SCENARIO_LABEL } from "./scenarios.js";
import { forecast, pointForecast, settle } from "./scoring.js";
import { createSheet } from "./sheet.js";
import { createDocument, draftBook, NOW, recordingApi, recordingStorage, turnOf } from "./testkit.js";

const GLOBALS = ["document", "location", "localStorage", "sessionStorage", "history"];
const real = new Map(GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
afterEach(() => {
  for (const [k, descriptor] of real) {
    if (descriptor) Object.defineProperty(globalThis, k, descriptor);
    else delete globalThis[k];
  }
});
const set = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });

const ROOT = new URL("../../../data/game/scenarios/", import.meta.url);
const packet = (id) => JSON.parse(readFileSync(new URL(`${id}.json`, ROOT), "utf8"));
const INDEX = JSON.parse(readFileSync(new URL("index.json", ROOT), "utf8")).scenarios;
const WARM = packet("warmup-2019");
const KEY = "predict:scenario:warmup-2019";

function page() {
  const doc = createDocument();
  set("document", doc);
  set("location", { pathname: "/", search: "", hash: "" });
  set("history", { state: null, pushState() {}, replaceState() {} });
  set("localStorage", recordingStorage());
  set("sessionStorage", recordingStorage());
  const dock = doc.createElement("div");
  doc.body.appendChild(dock);
  const app = { mode: null, setMode() {}, ui: { dock: () => dock, undock: () => dock.replaceChildren() } };
  const place = { frame() {}, show() {}, hide() {} };
  return { doc, dock, app, place };
}

const view = (dock) => ({
  $: (selector) => dock.querySelector(selector),
  all: (selector) => dock.querySelectorAll(selector),
  text: (selector) => dock.querySelector(selector)?.textContent ?? null,
  html: () => {
    const out = [];
    const walk = (e) => {
      out.push([...e.attrs].map(([k, v]) => `${k}=${v}`).join(" "), ...e.childNodes.filter((n) => !n.tagName).map((n) => n.data));
      e.children.forEach(walk);
    };
    walk(dock);
    return out.join("\n");
  },
});

/** The Scenario sheet as turn.js builds it: its own Drafts in memory, the results in `results`, the live coach in `coachStorage`. */
function mountScenario({ id = "warmup-2019", results = recordingStorage(), coachStorage = recordingStorage(), onScenario, onTurn, index = INDEX } = {}) {
  const p = page();
  const scenario = createPlay(normalizeScenario(packet(id)));
  const drafts = createScenarioDrafts(scenario);
  const api = recordingApi();
  const sheet = createSheet({
    app: p.app, model: scenario.model, drafts, place: p.place, coach: createCoach({ storage: coachStorage }), api, scenario,
    scenarios: { index: async () => index, results: createResults({ storage: results }) }, onScenario, onTurn,
  });
  return { ...p, ...view(p.dock), sheet, drafts, api, scenario, results, coachStorage };
}

/** The live Turn's sheet, on its own page, over the coach storage a Scenario was played beside. */
function mountLive({ coachStorage = recordingStorage(), index = INDEX, onScenario } = {}) {
  const p = page();
  const sheet = createSheet({
    app: p.app, model: turnOf(), drafts: draftBook(), place: p.place, coach: createCoach({ storage: coachStorage }), api: recordingApi(),
    scenarios: { index: async () => index, results: createResults({ storage: recordingStorage() }) }, onScenario, now: () => NOW,
  });
  return { ...p, ...view(p.dock), sheet };
}

const settleAll = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

function fill(m, text) {
  const f = m.$('[data-pr="field-median"]');
  f.enter(text);
  f.blur();
}

/** Walk the four Questions: a number is a median typed in, "skip" skips, null leaves it alone. Ends on Review. */
function playAll(m, plan) {
  m.sheet.open({ kind: "q", i: 0 });
  for (const step of plan) {
    if (step === "skip") m.$('[data-pr="skip"]').click();
    else {
      if (step !== null) fill(m, step);
      m.$('[data-pr="next"]').click();
    }
  }
}

const exactOnQ1 = (print) => [String(print), null, "skip", null];

test("a played Scenario writes nothing to the live coach, so the live Turn still shows its strip, Warm-up link and first mark", async () => {
  const coachStorage = recordingStorage();
  const m = mountScenario({ coachStorage });
  m.sheet.open({ kind: "q", i: 0 });
  assert.ok(m.$('[data-pr="coach"]'), "a Scenario still shows the help marks");
  fill(m, "4.3");
  m.$('[data-pr="next"]').click();
  m.$('[data-pr="skip"]').click();
  m.$('[data-pr="skip"]').click();
  m.$('[data-pr="skip"]').click();
  m.$('[data-pr="reveal"]').click();
  m.$('[data-pr="replay"]').click();
  assert.deepEqual(coachStorage.written, [], "a Draft, a skip, a Reveal and a Replay left the live coach alone");
  assert.equal(coachStorage.getItem("predict:coach"), null);
  m.sheet.close();

  const live = mountLive({ coachStorage });
  live.sheet.open({ kind: "q", i: 0 });
  await settleAll();
  assert.ok(live.$('[data-pr="strip"]'), "the live strip is still there");
  assert.ok(live.$('[data-pr="warmup"]'), "and so is its Warm-up link");
  assert.equal(live.$('[data-pr="coach"]')?.dataset.mark, "click", "and the first coach mark is the first one");
});

test("a Scenario carries none of the account: no Withdraw, saved line, sign-in, Save or menu, and keys still work", () => {
  const m = mountScenario();
  m.sheet.open({ kind: "q", i: 0 });
  for (const hook of ["withdraw", "withdraw-error", "saved", "edit-saved", "account-open", "account-menu", "account-signin", "account-name", "bar"]) {
    assert.equal(m.$(`[data-pr="${hook}"]`), null, hook);
  }
  const label = m.text('[data-pr="account"]');
  assert.equal(label, SCENARIO_LABEL, "the account menu's place holds the Scenario's own label");
  assert.match(label, /not count/, "which says it does not count");
  m.$('[data-pr="sheet"]').press("Escape");
  m.$('[data-pr="next"]').click();
  assert.equal(m.sheet.screen.i, 1, "a key and a click still work with no account menu");
  playAll(m, [null, null, null, null]);
  assert.ok(m.$('[data-pr="reveal"]'), "Review ends in Reveal");
  for (const hook of ["bar", "signin", "save", "finish-signup", "save-error", "save-note"]) assert.equal(m.$(`[data-pr="${hook}"]`), null, hook);
  assert.equal(m.api.calls.length, 0, "nothing went to the Worker");
});

test("a figure too large to score is refused in the field and leaves the Draft as it was", () => {
  const m = mountScenario();
  m.sheet.open({ kind: "q", i: 0 });
  fill(m, "4.3");
  const field = m.$('[data-pr="field-median"]');
  for (const typed of ["1e308", "-1e308", "1e999", "1000000001"]) {
    field.enter(typed);
    assert.equal(field.getAttribute("aria-invalid"), "true", typed);
    const said = m.text('[data-pr="field-error"]');
    assert.match(said, /1,000,000,000/, "the limit the figure broke is named");
    assert.match(said, /[a-z]{3,} [a-z]{2,}/i, "in words");
    assert.equal(m.$('[data-pr="field-error"]').hidden, false);
    assert.equal(m.drafts.get(m.scenario.model.questions[0].id).median, 4.3, `${typed} changed nothing`);
  }
  field.enter("1000000000");
  assert.equal(field.getAttribute("aria-invalid"), null, "the limit itself is taken");
  assert.equal(m.drafts.get(m.scenario.model.questions[0].id).median, 1e9);
  field.enter("-");
  assert.equal(m.$('[data-pr="field-error"]').hidden, true, "half-typed text says nothing");
});

test("Reveal on a total that is not a number stays on Review with the reason and writes no record", () => {
  const results = recordingStorage();
  results.setItem(KEY, JSON.stringify({ v: 1, best: 80, latest: 80 }));
  const m = mountScenario({ results });
  m.drafts.set(m.scenario.model.questions[0].id, { median: 1e308, low: null, high: null }); // past the field, as a bug or a stale Draft could
  m.sheet.open({ kind: "review" });
  assert.equal(m.$('[data-pr="reveal-error"]').hidden, true);
  m.$('[data-pr="reveal"]').click();
  assert.equal(m.sheet.screen.kind, "review", "no results");
  assert.equal(m.$('[data-pr="results"]'), null);
  assert.equal(m.$('[data-pr="reveal-error"]').hidden, false);
  assert.match(m.text('[data-pr="reveal-error"]'), /can't be scored/);
  assert.equal(results.getItem(KEY), JSON.stringify({ v: 1, best: 80, latest: 80 }), "the earlier best is still there");
  assert.deepEqual(results.written, [`${KEY}={"v":1,"best":80,"latest":80}`], "and nothing was written after it");
});

test("Back from Review goes to the last Question: no results, and no Print anywhere in the page", () => {
  const m = mountScenario();
  playAll(m, ["4.3", null, null, null]);
  assert.ok(m.$('[data-pr="review"]'));
  m.$('[data-pr="back"]').click();
  assert.equal(m.sheet.screen.kind, "q");
  assert.equal(m.sheet.screen.i, 3);
  assert.equal(m.$('[data-pr="results"]'), null);
  assert.equal(m.$('[data-pr="result"]'), null);
  const page = m.html();
  assert.ok(!page.includes("first seen"), "no first-seen time before Reveal");
  for (const q of WARM.questions) assert.ok(!page.includes(q.happened), "no note before Reveal");
  m.$('[data-pr="dot-review"]').click();
  m.$('[data-pr="dot"][data-i="0"]').click();
  assert.equal(m.sheet.screen.kind, "q", "a dot from Review shows its Question too");
  assert.equal(m.$('[data-pr="results"]'), null);
});

test("Reveal settles on the visitor's Drafts: the card and the total are the Points of what was typed", () => {
  const m = mountScenario();
  playAll(m, exactOnQ1(WARM.questions[0].print.value));
  m.$('[data-pr="reveal"]').click();
  const q0 = WARM.questions[0];
  const expected = settle(forecast(q0.print.value, q0.print.value, q0.print.value), pointForecast(q0.naive.value), q0.print.value, q0.scale).points;
  assert.ok(expected > 50, "an exact forecast beats Naive by a lot");
  const cards = m.all('[data-pr="result"]');
  assert.equal(cards.length, 4, "every card shows at once");
  assert.equal(cards[0].dataset.points, expected.toFixed(6));
  assert.match(m.text('[data-pr="yours"]'), /^Forecast 4\.3$/);
  assert.equal(m.$('[data-pr="total-points"]').dataset.points, expected.toFixed(6), "the others were skipped or left alone, which score 0");
  for (const c of cards.slice(1)) assert.equal(c.dataset.points, (0).toFixed(6));
  assert.equal(m.all('[data-pr="spread-points"]').length, 4, "Spread's Points are beside yours");
  assert.equal(m.all('[data-pr="happened"]').length, 4);
  assert.equal(m.api.calls.length, 0, "nothing went to the Worker");
});

test("Reveal keeps best and latest on this device, and a worse play keeps the best", () => {
  const results = recordingStorage();
  const m = mountScenario({ results });
  assert.equal(results.getItem(KEY), null);
  playAll(m, exactOnQ1(WARM.questions[0].print.value));
  m.$('[data-pr="reveal"]').click();
  const shown = Number(m.$('[data-pr="total-points"]').dataset.points);
  const { v, best: first, latest } = JSON.parse(results.getItem(KEY));
  assert.equal(v, 1);
  assert.ok(first > 50 && Math.abs(first - shown) < 1e-6, "best is the total the page shows");
  assert.equal(latest, first);
  const n = Math.round(first);
  assert.match(m.text('[data-pr="total-record"]'), new RegExp(`best \\+${n}\\b.*latest \\+${n}\\b`), "the record shows the best and the latest the page just scored");

  m.$('[data-pr="replay"]').click();
  for (let i = 0; i < 4; i++) m.$('[data-pr="skip"]').click();
  m.$('[data-pr="reveal"]').click();
  assert.deepEqual(JSON.parse(results.getItem(KEY)), { v: 1, best: first, latest: 0 }, "skipping everything scores 0 and keeps the best");
  assert.match(m.text('[data-pr="total-record"]'), new RegExp(`best \\+${n}\\b.*latest 0\\b`), "a play that scored nothing keeps the best and shows 0 as the latest");
  assert.deepEqual(results.written.map((w) => w.split("=")[0]), [KEY, KEY], "the Scenario's own key and nothing else");
});

test("Replay starts blank: no Draft, no field text, no results, and the record is left alone", () => {
  const results = recordingStorage();
  const m = mountScenario({ results });
  playAll(m, exactOnQ1(WARM.questions[0].print.value));
  m.$('[data-pr="reveal"]').click();
  const record = results.getItem(KEY);
  m.$('[data-pr="replay"]').click();
  assert.equal(m.sheet.screen.kind, "q");
  assert.equal(m.sheet.screen.i, 0);
  assert.equal(m.$('[data-pr="field-median"]').value, "");
  assert.equal(m.drafts.ids().length, 0);
  assert.deepEqual(m.all('[data-pr="dot"]').map((d) => d.dataset.state), ["none", "none", "none", "none"]);
  assert.equal(m.$('[data-pr="results"]'), null);
  m.$('[data-pr="dot-review"]').click();
  assert.equal(m.sheet.screen.kind, "review", "Review is reachable again, and results are not");
  assert.equal(results.getItem(KEY), record, "Replay writes nothing");
});

test("once revealed a click on a dot goes back to the results, never to a Question or an early Review", () => {
  const m = mountScenario();
  playAll(m, exactOnQ1(WARM.questions[0].print.value));
  m.$('[data-pr="reveal"]').click();
  m.$('[data-pr="dot"][data-i="1"]').click();
  assert.equal(m.sheet.screen.kind, "results");
  m.$('[data-pr="dot-review"]').click();
  assert.equal(m.sheet.screen.kind, "results");
});

test("a Scenario has no Lock: its Question opens, shows the Lock it stood at, and never counts down or locks", () => {
  const m = mountScenario();
  m.sheet.open({ kind: "q", i: 0 });
  assert.ok(m.$('[data-pr="question"]'), "the 2019 Lock is long past, yet Question 1 shows");
  assert.equal(m.$('[data-pr="locked"]'), null);
  assert.match(m.text('[data-pr="lock"]'), /13 May 2019 00:00 ET/, "the Lock it stood at, not a countdown");
  m.sheet.tick();
  assert.equal(m.sheet.screen.kind, "q", "a tick does not lock it");
  assert.doesNotMatch(m.text('[data-pr="lock"]'), /Locked|Locks|in \d/);
  m.sheet.go({ kind: "review" });
  assert.equal(m.sheet.screen.kind, "review");
});

test("a Scenario's Drafts are never stored, so they leave no key and a fresh page starts blank", () => {
  const m = mountScenario();
  m.sheet.open({ kind: "q", i: 0 });
  fill(m, "4.3");
  assert.equal(m.drafts.ids().length, 1);
  assert.deepEqual(globalThis.localStorage.written, [], "nothing reached the page's storage");
  assert.deepEqual(m.coachStorage.written, []);

  const again = mountScenario();
  again.sheet.open({ kind: "q", i: 0 });
  assert.equal(again.$('[data-pr="field-median"]').value, "");
});

test("the Scenarios list shows each Scenario with its record, and a pick goes to onScenario", async () => {
  const picked = [];
  const results = recordingStorage();
  results.setItem("predict:scenario:warmup-2019", JSON.stringify({ v: 1, best: 80, latest: 12 }));
  const m = mountScenario({ results, onScenario: (id) => picked.push(id), onTurn: () => picked.push("turn") });
  m.sheet.open({ kind: "q", i: 0 });
  await settleAll();
  assert.equal(m.$('[data-pr="scenarios-toggle"]').hidden, false);
  m.$('[data-pr="scenarios-toggle"]').click();
  assert.equal(m.all('[data-pr="scenario-open"]').length, 4);
  assert.match(m.$('[data-pr="scenario-record"]').textContent, /best \+80\b.*latest \+12\b/);
  m.$('[data-pr="scenario-open"][data-id="gas-spike-2022"]').click();
  m.$('[data-pr="turn-open"]').click();
  assert.deepEqual(picked, ["gas-spike-2022", "turn"]);
});

test("the strip's Warm-up link opens the Warm-up through onScenario", async () => {
  const picked = [];
  const live = mountLive({ onScenario: (id) => picked.push(id) });
  live.sheet.open({ kind: "q", i: 0 });
  await settleAll();
  live.$('[data-pr="warmup"]').click();
  assert.deepEqual(picked, ["warmup-2019"]);
});

test("the refusal's Play-the-Warm-up button opens the Warm-up once the index is known, and is not there before it", async () => {
  const picked = [];
  const live = mountLive({ onScenario: (id) => picked.push(id) });
  live.sheet.open({ kind: "refusal", reason: "account_too_new", joinsAt: "2026-12-12T00:00:00.000Z" });
  assert.equal(live.$('[data-pr="warmup-play"]'), null, "no button until the index says a Scenario exists");
  await settleAll();
  assert.ok(live.text('[data-pr="refusal"]').includes(refusalText("account_too_new", "2026-12-12T00:00:00.000Z", true).body), "the refusal says a Scenario can be played now");
  live.$('[data-pr="warmup-play"]').click();
  assert.deepEqual(picked, ["warmup-2019"]);
  const none = mountLive({ index: null });
  none.sheet.open({ kind: "refusal", reason: "account_too_new", joinsAt: "2026-12-12T00:00:00.000Z" });
  await settleAll();
  assert.equal(none.$('[data-pr="warmup-play"]'), null, "a host with no index offers none");
  assert.doesNotMatch(none.text('[data-pr="refusal"]'), /play a Scenario/);
});

test("Review says what Reveal keeps: best and latest on this device, and nothing sent", () => {
  const m = mountScenario();
  playAll(m, ["4.3", null, null, null]);
  const said = m.$('[data-pr="scenario-review"]').textContent;
  assert.match(said, /best/);
  assert.match(said, /latest/);
  assert.match(said, /this device/);
  assert.match(said, /nothing is sent/i);
  assert.ok(!m.html().includes("Nothing is saved"), "the old line, which was false once Reveal stored a record, is gone");
});
