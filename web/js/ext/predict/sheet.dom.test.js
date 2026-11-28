import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createCoach } from "./coach.js";
import { createSheet } from "./sheet.js";
import { createDocument, draftBook, LOCK, NOW, recordingApi, recordingStorage, settle, turnOf } from "./testkit.js";

const GLOBALS = ["document", "location", "localStorage", "sessionStorage", "history"];
const real = new Map(GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
afterEach(() => {
  for (const [k, descriptor] of real) {
    if (descriptor) Object.defineProperty(globalThis, k, descriptor);
    else delete globalThis[k];
  }
});

const set = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });

const PLAYER = { player: { id: "p1", kind: "human", name: "Ada" }, signedIn: true, hasSavedForecast: false };
const NO_PLAYER = { player: null, signedIn: true, hasSavedForecast: false };
const BOT = { id: "a1", name: "Bot", createdAt: "2026-11-28T00:00:00.000Z", retiredAt: null };
const refused = (error, status = 500) => ({ ok: false, status, error });

/** The real sheet over a fake document: its own HTML, its own handlers, an api that records every call. */
function mount({ api = recordingApi(), scenarios = false } = {}) {
  const doc = createDocument();
  set("document", doc);
  const url = { pathname: "/", search: "", hash: "" };
  const pushed = [];
  set("location", url);
  set("history", { state: null, pushState: (...a) => pushed.push(a), replaceState: (...a) => pushed.push(a) });
  set("localStorage", recordingStorage());
  set("sessionStorage", recordingStorage());
  const dock = doc.createElement("div");
  doc.body.appendChild(dock);
  const clock = { now: NOW };
  const app = { mode: null, setMode() {}, ui: { dock: () => dock, undock: () => dock.replaceChildren() } };
  const place = { frame() {}, show() {}, hide() {} };
  const storage = recordingStorage();
  const coachStorage = recordingStorage();
  const drafts = draftBook(storage);
  const model = turnOf();
  const sheet = createSheet({
    app, model, drafts, place, coach: createCoach({ storage: coachStorage }), api, scenarios: async () => scenarios, now: () => clock.now,
  });
  const $ = (selector) => dock.querySelector(selector);
  const text = (selector) => $(selector)?.textContent ?? null;
  return { doc, dock, sheet, api, drafts, model, clock, url, pushed, $, text, storages: [storage, coachStorage, globalThis.localStorage, globalThis.sessionStorage] };
}

const holdDrafts = (m, medians) => medians.forEach((v, i) => v !== null && m.drafts.set(m.model.questions[i].id, { median: v, low: null, high: null }));

test("typing or drawing a Draft, and editing a saved Forecast, send nothing until Save", async () => {
  const m = mount();
  const saved = { question: m.model.questions[2].id, low: 3, median: 3.1, high: 3.2, version: 7, receipt: "ab12" };
  m.sheet.setSession(PLAYER, [saved]);
  m.sheet.open({ kind: "q", i: 0 });
  m.$('[data-pr="field-median"]').enter("3.5");
  m.$('[data-pr="field-median"]').blur();
  m.$('[data-pr="next"]').click();
  m.$('[data-pr="field-median"]').enter("3.4");
  m.$('[data-pr="field-median"]').blur();
  m.sheet.go({ kind: "q", i: 2 });
  m.$('[data-pr="edit-saved"]').click();
  m.sheet.go({ kind: "review" });
  assert.deepEqual(m.api.calls, [], "no request left the page");
  assert.equal(m.drafts.ids().length, 3, "the Drafts are on the device");

  m.$('[data-pr="save"]').click();
  await settle();
  const sent = new Map(m.api.named("saveForecast").map((c) => [c[1], c[2]]));
  assert.deepEqual(sent.get(m.model.questions[0].id), { low: 3.5, median: 3.5, high: 3.5 });
  assert.deepEqual(sent.get(m.model.questions[1].id), { low: 3.4, median: 3.4, high: 3.4 });
  assert.deepEqual(sent.get(m.model.questions[2].id), { low: 3, median: 3.1, high: 3.2 });
  assert.equal(m.api.calls.length, 3, "Save is the only thing that sent a Forecast");
});

test("the saved version a visitor reads is the one the server answered", async () => {
  const m = mount();
  m.sheet.setSession(PLAYER, []);
  holdDrafts(m, [3.5, null, null]);
  m.sheet.open({ kind: "review" });
  m.$('[data-pr="save"]').click();
  await settle();
  assert.match(m.text('[data-pr="row"][data-i="0"]'), /· v7 · receipt 7ab9…/);
  m.sheet.go({ kind: "q", i: 0 });
  assert.match(m.text('[data-pr="saved-text"]'), /· v7 · receipt 7ab9…/);
  m.$('[data-pr="edit-saved"]').click();
  m.sheet.go({ kind: "review" });
  m.$('[data-pr="save"]').click();
  await settle();
  assert.match(m.text('[data-pr="row"][data-i="0"]'), /· v8 · /, "the second save shows the second version");
});

test("a save that landed sets hasSavedForecast, which ends the strip, and one that did not leaves it", async () => {
  const fresh = mount();
  fresh.sheet.setSession(PLAYER, []);
  fresh.sheet.open({ kind: "q", i: 0 });
  assert.ok(fresh.$('[data-pr="strip"]'), "a Player who has never saved sees the strip");

  const down = mount({ api: recordingApi({ saveForecast: () => refused("internal") }) });
  down.sheet.setSession(PLAYER, []);
  holdDrafts(down, [3.5, null, null]);
  down.sheet.open({ kind: "review" });
  down.$('[data-pr="save"]').click();
  await settle();
  down.sheet.go({ kind: "q", i: 0 });
  assert.ok(down.$('[data-pr="strip"]'), "nothing was saved, so the strip stays");

  const m2 = mount();
  m2.sheet.setSession(PLAYER, []);
  holdDrafts(m2, [3.5, 3.6, null]);
  m2.sheet.open({ kind: "review" });
  m2.$('[data-pr="save"]').click();
  await settle();
  m2.sheet.go({ kind: "q", i: 0 });
  assert.equal(m2.$('[data-pr="strip"]'), null, "a saved Forecast ends the strip");
});

test("a save the server answers with no_session sends the visitor to sign in", async () => {
  const m = mount({ api: recordingApi({ saveForecast: () => refused("no_session", 401) }) });
  m.sheet.setSession(PLAYER, []);
  holdDrafts(m, [3.5, null, null]);
  m.sheet.open({ kind: "review" });
  assert.ok(m.$('[data-pr="save"]'));
  m.$('[data-pr="save"]').click();
  await settle();
  assert.equal(m.$('[data-pr="save"]'), null, "there is nothing to press that cannot work");
  const link = m.$('[data-pr="signin"]');
  assert.equal(link.getAttribute("href"), "/auth/github?return=%2F%23turn%3Dreview");
  assert.match(m.text('[data-pr="row"][data-i="0"]'), /Your session ended/);
  assert.equal(m.drafts.ids().length, 1, "the Draft is kept");
});

test("a signed-in visitor with no Player is sent to the sign-up, and the Lock is not an exception", async () => {
  const m = mount();
  m.sheet.open({ kind: "review" });
  assert.ok(m.$('[data-pr="signin"]'));
  m.sheet.setSession(NO_PLAYER, []);
  assert.ok(m.$('[data-pr="signup"]'), "Review gives way to the sign-up");

  const late = mount();
  late.sheet.open({ kind: "review" });
  late.clock.now = LOCK + 1000;
  late.sheet.setSession(NO_PLAYER, []);
  assert.equal(late.$('[data-pr="signup"]'), null, "after the Lock there is nothing to save");
  assert.ok(late.$('[data-pr="locked"]'));

  const quiet = mount();
  quiet.sheet.open({ kind: "q", i: 1 });
  quiet.sheet.setSession(NO_PLAYER, []);
  assert.equal(quiet.$('[data-pr="signup"]'), null, "a visitor reading a Question is left there");
});

test("registering lands on Review with the Save button, under the name chosen", async () => {
  const m = mount();
  holdDrafts(m, [3.5, null, null]);
  m.sheet.open({ kind: "review" });
  m.sheet.setSession(NO_PLAYER, []);
  m.$('[data-pr="signup-name"]').enter("Ada");
  m.$('[data-pr="signup-form"]').submit();
  await settle();
  assert.deepEqual(m.api.named("register"), [["register", "Ada"]]);
  assert.ok(m.$('[data-pr="review"]'));
  assert.ok(m.$('[data-pr="save"]'));
  assert.equal(m.text('[data-pr="account"]'), "Signed in as Ada");
});

test("Delete account asks first, and a deleted account leaves the sheet signed out", async () => {
  const m = mount();
  m.sheet.setSession(PLAYER, []);
  m.sheet.open({ kind: "q", i: 0 });
  m.$('[data-pr="account-open"]').click();
  m.$('[data-pr="menu-delete"]').click();
  assert.ok(m.$('[data-pr="delete"]'));
  assert.deepEqual(m.api.named("deleteAccount"), [], "choosing it from the menu deletes nothing");
  m.$('[data-pr="delete"]').click();
  m.$('[data-pr="delete-error"]').click();
  assert.deepEqual(m.api.named("deleteAccount"), [], "only the confirm button deletes");
  m.$('[data-pr="account-back"]').click();
  assert.deepEqual(m.api.named("deleteAccount"), [], "backing out deletes nothing");

  m.$('[data-pr="account-open"]').click();
  m.$('[data-pr="menu-delete"]').click();
  m.$('[data-pr="delete-confirm"]').click();
  await settle();
  assert.equal(m.api.named("deleteAccount").length, 1);
  assert.ok(m.$('[data-pr="deleted"]'));
  assert.match(m.text('[data-pr="account"]'), /^Not signed in/);
  assert.equal(m.$('[data-pr="account-open"]').hidden, true);
});

async function openAgents(m) {
  m.sheet.setSession(PLAYER, []);
  m.sheet.open({ kind: "q", i: 0 });
  m.$('[data-pr="account-open"]').click();
  m.$('[data-pr="menu-agents"]').click();
  await settle();
}

test("Retire asks first, and Cancel retires nothing", async () => {
  const m = mount({ api: recordingApi({ agents: { ok: true, agents: [BOT] } }) });
  await openAgents(m);
  m.$('[data-pr="agent-retire"]').click();
  assert.deepEqual(m.api.named("retireAgent"), [], "the first press only asks");
  assert.ok(m.$('[data-pr="agent-retire-yes"]'));
  m.$('[data-pr="agent-retire-no"]').click();
  assert.deepEqual(m.api.named("retireAgent"), []);
  assert.equal(m.$('[data-pr="agent-retire-yes"]'), null);
  m.$('[data-pr="agent-retire"]').click();
  m.$('[data-pr="agent-retire-yes"]').click();
  await settle();
  assert.deepEqual(m.api.named("retireAgent"), [["retireAgent", "a1"]]);
});

test("an Agent's token is shown once and is written to no storage, no URL and no history", async () => {
  const m = mount({ api: recordingApi({ agents: { ok: true, agents: [BOT] } }) });
  await openAgents(m);
  m.$('[data-pr="agent-name"]').enter("Bot");
  m.$('[data-pr="agent-attest"]').check(true);
  m.$('[data-pr="agent-form"]').submit();
  await settle();
  const token = m.text('[data-pr="token"]');
  assert.match(token, /^TOKEN-never-stored/, "it is on screen");
  assert.deepEqual(m.api.named("createAgent"), [["createAgent", "Bot", true]]);

  m.$('[data-pr="token-done"]').click();
  assert.equal(m.$('[data-pr="token-panel"]'), null, "I have saved it removes it");
  assert.equal(m.dock.textContent.includes(token), false, "and nothing on the page still holds it");

  m.$('[data-pr="agent-rotate"]').click();
  await settle();
  const rotated = m.text('[data-pr="token"]');
  assert.match(rotated, /^ROTATED-never-stored/);

  for (const secret of [token, rotated]) {
    assert.equal(m.storages.some((s) => s.written.some((w) => w.includes(secret))), false, "no storage holds it");
    assert.equal(JSON.stringify(m.url).includes(secret), false, "the URL does not");
    assert.equal(JSON.stringify(m.pushed).includes(secret), false, "no history entry does");
  }
  assert.equal(m.storages.every((s) => s.written.every((w) => !/token/i.test(w))), true);
});

test("a save the server answers 404 says the Question is not open for saving, not that an Agent is missing", async () => {
  const m = mount({ api: recordingApi({ saveForecast: () => refused("not_found", 404) }) });
  m.sheet.setSession(PLAYER, []);
  holdDrafts(m, [3.5, null, null]);
  m.sheet.open({ kind: "review" });
  m.$('[data-pr="save"]').click();
  await settle();
  const row = m.text('[data-pr="row"][data-i="0"]');
  assert.match(row, /isn't open for saving yet/);
  assert.doesNotMatch(row, /Agent/);
  assert.equal(m.drafts.ids().length, 1, "the Draft is kept");
});

const SIGN_IN = "/auth/github?return=%2F%23turn%3Dreview";

test("a lost session on the sign-up form offers sign-in", async () => {
  const m = mount({ api: recordingApi({ register: refused("no_session", 401) }) });
  m.sheet.open({ kind: "review" });
  m.sheet.setSession(NO_PLAYER, []);
  m.$('[data-pr="signup-name"]').enter("Ada");
  m.$('[data-pr="signup-form"]').submit();
  await settle();
  assert.equal(m.$('[data-pr="signin"]').getAttribute("href"), SIGN_IN);
  assert.equal(m.$('[data-pr="signup-error"]').hidden, false);
});

test("a lost session on My Agents offers sign-in", async () => {
  const m = mount({ api: recordingApi({ createAgent: refused("no_session", 401) }) });
  await openAgents(m);
  m.$('[data-pr="agent-name"]').enter("Bot");
  m.$('[data-pr="agent-attest"]').check(true);
  m.$('[data-pr="agent-form"]').submit();
  await settle();
  assert.equal(m.$('[data-pr="signin"]').getAttribute("href"), SIGN_IN);
  assert.equal(m.$('[data-pr="agents-error"]').hidden, false);
});

test("a lost session on Delete account offers sign-in", async () => {
  const m = mount({ api: recordingApi({ deleteAccount: refused("no_session", 401) }) });
  m.sheet.setSession(PLAYER, []);
  m.sheet.open({ kind: "q", i: 0 });
  m.$('[data-pr="account-open"]').click();
  m.$('[data-pr="menu-delete"]').click();
  m.$('[data-pr="delete-confirm"]').click();
  await settle();
  assert.equal(m.$('[data-pr="signin"]').getAttribute("href"), SIGN_IN);
  assert.equal(m.$('[data-pr="delete-error"]').hidden, false);
});
