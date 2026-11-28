// The Scenario sheet's own wiring, run through the real sheet over the fake document: Review, Reveal, the record, Replay,
// the clock, and what a Scenario must never touch. The scoring maths are tested in scoring.test.js and scenarios.test.js.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCoach } from "./coach.js";
import { normalizeScenario } from "./data.js";
import { createPlay, createResults, createScenarioDrafts } from "./scenarios.js";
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
  for (const hook of ["withdraw", "withdraw-error", "saved", "edit-saved", "account-open", "account-menu"]) {
    assert.equal(m.$(`[data-pr="${hook}"]`), null, hook);
  }
  assert.equal(m.text('[data-pr="account"]'), "Scenario: practice, not counted");
  m.$('[data-pr="sheet"]').press("Escape");
  m.$('[data-pr="next"]').click();
  assert.equal(m.sheet.screen.i, 1, "a key and a click still work with no account menu");
  playAll(m, [null, null, null, null]);
  assert.ok(m.$('[data-pr="reveal"]'), "Review ends in Reveal");
  for (const hook of ["signin", "save", "finish-signup", "nothing-to-save"]) assert.equal(m.$(`[data-pr="${hook}"]`), null, hook);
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
    assert.match(m.text('[data-pr="field-error"]'), /^That is too large to score\. Low, Median and High must each be at most 1,000,000,000\.$/);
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
