import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { createCoach } from "./coach.js";
import { createSheet } from "./sheet.js";
import { createResults } from "./scenarios.js";
import { draftBook, fakePage, gasQuestion, LOCK, NOW, recordingApi, recordingStorage, settle, swapGlobals, turnOf } from "./testkit.js";
import { errorText } from "./account.js";

const set = swapGlobals(["document", "location", "localStorage", "sessionStorage", "history"]);

const PLAYER = { player: { id: "p1", kind: "human", name: "Ada" }, signedIn: true, hasSavedForecast: false };
const NO_PLAYER = { player: null, signedIn: true, hasSavedForecast: false };
const BOT = { id: "a1", name: "Bot", createdAt: "2026-11-28T00:00:00.000Z", retiredAt: null };
const refused = (error, status = 500) => ({ ok: false, status, error });

/** The real sheet over a fake document: its own HTML, its own handlers, an api that records every call. */
function mount({ api = recordingApi(), index = null, codes, overrides, onRetrySession } = {}) {
  const url = { pathname: "/", search: "", hash: "" };
  const pushed = [];
  const { doc, dock, app } = fakePage(set, {
    location: url, history: { state: null, pushState: (...a) => pushed.push(a), replaceState: (...a) => pushed.push(a) },
  });
  const clock = { now: NOW };
  const place = { frame() {}, show() {}, hide() {} };
  const storage = recordingStorage();
  const coachStorage = recordingStorage();
  const drafts = draftBook(storage);
  const model = turnOf(codes, overrides);
  const sheet = createSheet({
    app, model, drafts, place, coach: createCoach({ storage: coachStorage }), api, now: () => clock.now, onRetrySession,
    scenarios: { index: async () => index, results: createResults({ storage: recordingStorage() }) },
  });
  const $ = (selector) => dock.querySelector(selector);
  const text = (selector) => $(selector)?.textContent ?? null;
  return { doc, dock, sheet, api, drafts, model, clock, url, pushed, $, text, storages: [storage, coachStorage, globalThis.localStorage, globalThis.sessionStorage] };
}

const holdDrafts = (m, medians) => medians.forEach((v, i) => v !== null && m.drafts.set(m.model.questions[i].id, { median: v, low: null, high: null }));

// Gestures the sheet's tests repeat: each does what the visitor does, then lets the answer land.
const save = async (m) => {
  m.$('[data-pr="save"]').click();
  await settle();
};
const withdraw = async (m) => {
  m.$('[data-pr="withdraw"]').click();
  await settle();
};
const signUp = async (m, name) => {
  m.$('[data-pr="signup-name"]').enter(name);
  m.$('[data-pr="signup-form"]').submit();
  await settle();
};
const createAgent = async (m, name) => {
  m.$('[data-pr="agent-name"]').enter(name);
  m.$('[data-pr="agent-attest"]').check(true);
  m.$('[data-pr="agent-form"]').submit();
  await settle();
};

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

  await save(m);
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
  await save(m);
  assert.match(m.text('[data-pr="row"][data-i="0"]'), /· v7 · receipt 7ab9…/);
  m.sheet.go({ kind: "q", i: 0 });
  assert.match(m.text('[data-pr="saved-text"]'), /· v7 · receipt 7ab9…/);
  m.$('[data-pr="edit-saved"]').click();
  m.sheet.go({ kind: "review" });
  await save(m);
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
  await save(m);
  assert.equal(m.$('[data-pr="save"]'), null, "there is nothing to press that cannot work");
  const link = m.$('[data-pr="signin"]');
  assert.equal(link.getAttribute("href"), "/auth/github?return=%2F%23turn%3Dreview");
  assert.ok(m.text('[data-pr="row"][data-i="0"]').includes(errorText("no_session", "forecast")), "the row says the session ended");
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
});

test("the first answer, a signed-in visitor with no Player, opens the sign-up whatever screen the sheet is on", async () => {
  for (const screen of [{ kind: "q", i: 0 }, { kind: "q", i: 1 }, { kind: "rules" }]) {
    const m = mount();
    m.sheet.open(screen);
    assert.equal(m.$('[data-pr="signup"]'), null, "nothing to register before the session answers");
    m.sheet.setSession(NO_PLAYER, []);
    assert.ok(m.$('[data-pr="signup"]'), `the sign-up opens from ${JSON.stringify(screen)}`);
  }

  const late = mount();
  late.sheet.open({ kind: "q", i: 1 });
  late.clock.now = LOCK + 1000;
  late.sheet.setSession(NO_PLAYER, []);
  assert.equal(late.$('[data-pr="signup"]'), null, "after the Lock there is nothing to save");
});

test("only the first answer opens the sign-up, a later one leaves the visitor where they are", async () => {
  const signedOutFirst = mount();
  signedOutFirst.sheet.open({ kind: "q", i: 1 });
  signedOutFirst.sheet.setSession({ player: null, signedIn: false, hasSavedForecast: false }, []);
  signedOutFirst.sheet.setSession(NO_PLAYER, []);
  assert.equal(signedOutFirst.$('[data-pr="signup"]'), null, "a later answer does not yank the visitor from the Question");

  const left = mount();
  left.sheet.open({ kind: "q", i: 0 });
  left.sheet.setSession(NO_PLAYER, []);
  left.sheet.go({ kind: "q", i: 2 });
  left.sheet.setSession(NO_PLAYER, []);
  assert.equal(left.$('[data-pr="signup"]'), null, "a visitor who left the sign-up is not sent back");
  assert.ok(left.$('[data-pr="field-median"]'));
});

test("registering lands on Review with the Save button, under the name chosen", async () => {
  const m = mount();
  holdDrafts(m, [3.5, null, null]);
  m.sheet.open({ kind: "review" });
  m.sheet.setSession(NO_PLAYER, []);
  await signUp(m, "Ada");
  assert.deepEqual(m.api.named("register"), [["register", "Ada"]]);
  assert.ok(m.$('[data-pr="review"]'));
  assert.ok(m.$('[data-pr="save"]'));
  assert.match(m.text('[data-pr="account"]'), /Ada/, "the line names the Player just registered");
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
  await createAgent(m, "Bot");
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
  await save(m);
  const row = m.text('[data-pr="row"][data-i="0"]');
  assert.ok(row.includes(errorText("not_found", "forecast")), "the row carries the text for a Forecast save that met a 404");
  assert.doesNotMatch(row, /Agent/);
  assert.equal(m.drafts.ids().length, 1, "the Draft is kept");
});

const SIGN_IN = "/auth/github?return=%2F%23turn%3Dreview";

test("a lost session on the sign-up form offers sign-in", async () => {
  const m = mount({ api: recordingApi({ register: refused("no_session", 401) }) });
  m.sheet.open({ kind: "review" });
  m.sheet.setSession(NO_PLAYER, []);
  await signUp(m, "Ada");
  assert.equal(m.$('[data-pr="signin"]').getAttribute("href"), SIGN_IN);
  assert.equal(m.$('[data-pr="signup-error"]').hidden, false);
});

test("a lost session on My Agents offers sign-in", async () => {
  const m = mount({ api: recordingApi({ createAgent: refused("no_session", 401) }) });
  await openAgents(m);
  await createAgent(m, "Bot");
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

const savedOn = (m, i, version = 7) => ({ question: m.model.questions[i].id, low: 3, median: 3.1, high: 3.2, version, receipt: "ab12cd34" });

test("a saved Question offers Withdraw, and only an unsaved one offers Skip", () => {
  const m = mount();
  m.sheet.setSession(PLAYER, [savedOn(m, 1)]);
  m.sheet.open({ kind: "q", i: 0 });
  assert.equal(m.$('[data-pr="skip"]').hidden, false);
  assert.equal(m.$('[data-pr="withdraw"]').hidden, true);
  m.sheet.go({ kind: "q", i: 1 });
  assert.equal(m.$('[data-pr="skip"]').hidden, true, "Skip would say Naive while the server keeps the Forecast");
  assert.equal(m.$('[data-pr="withdraw"]').hidden, false);
  m.$('[data-pr="edit-saved"]').click();
  assert.equal(m.$('[data-pr="withdraw"]').hidden, false, "editing it does not make it unsaved");
});

test("Withdraw sends the DELETE, and only then does the Question read as skipped", async () => {
  let answer;
  const m = mount({ api: recordingApi({ deleteForecast: () => new Promise((resolve) => (answer = resolve)) }) });
  m.sheet.setSession(PLAYER, [savedOn(m, 1)]);
  m.sheet.open({ kind: "q", i: 1 });
  m.$('[data-pr="withdraw"]').click();
  assert.deepEqual(m.api.named("deleteForecast"), [["deleteForecast", m.model.questions[1].id]]);
  assert.equal(m.$('[data-pr="withdraw"]').disabled, true, "one DELETE at a time");
  assert.equal(m.$('[data-pr="saved"]').hidden, false, "the Forecast is saved until the Worker says it is not");
  assert.equal(m.$('[data-pr="skipped"]').hidden, true);

  answer({ ok: true, version: 8 });
  await settle();
  assert.equal(m.$('[data-pr="saved"]').hidden, true);
  assert.equal(m.$('[data-pr="skipped"]').hidden, false);
  assert.match(m.text('[data-pr="skipped"]'), /^Withdrawn\./);
  assert.equal(m.$('[data-pr="skip"]').hidden, false);
  assert.equal(m.$('[data-pr="withdraw"]').hidden, true);
  assert.equal(m.sheet.saved.size, 0);
  m.sheet.go({ kind: "review" });
  assert.equal(m.$('[data-pr="row"][data-i="1"]').getAttribute("data-state"), "skip");
  assert.equal(m.text('[data-pr="row"][data-i="1"]').includes("Skipped → Naive"), true);
});

test("a DELETE that fails keeps the saved Forecast on screen and says why", async () => {
  const m = mount({ api: recordingApi({ deleteForecast: refused("internal") }) });
  m.sheet.setSession(PLAYER, [savedOn(m, 1)]);
  m.sheet.open({ kind: "q", i: 1 });
  await withdraw(m);
  assert.equal(m.$('[data-pr="saved"]').hidden, false);
  assert.match(m.text('[data-pr="saved-text"]'), /v7/);
  assert.equal(m.$('[data-pr="withdraw-error"]').hidden, false);
  assert.match(m.text('[data-pr="withdraw-error"]'), /^Not withdrawn\. The server failed\./);
  assert.equal(m.$('[data-pr="skipped"]').hidden, true, "it is not skipped");
  assert.equal(m.drafts.isSkipped(m.model.questions[1].id), false);
  assert.equal(m.$('[data-pr="withdraw"]').disabled, false, "and it can be tried again");
  m.sheet.go({ kind: "review" });
  assert.equal(m.$('[data-pr="row"][data-i="1"]').getAttribute("data-state"), "saved");
  assert.match(m.text('[data-pr="row"][data-i="1"]'), /Saved median 3\.100/);
});

test("a Question skipped on this device but saved from another reads as saved, never as Naive", () => {
  const m = mount();
  m.drafts.skip(m.model.questions[1].id);
  m.sheet.setSession(PLAYER, [savedOn(m, 1)]);
  m.sheet.open({ kind: "q", i: 1 });
  assert.equal(m.$('[data-pr="skipped"]').hidden, true, "the server scores the saved Forecast at the Lock");
  assert.equal(m.$('[data-pr="saved"]').hidden, false);
  m.sheet.go({ kind: "review" });
  assert.equal(m.$('[data-pr="row"][data-i="1"]').getAttribute("data-state"), "saved");
  assert.equal(m.text('[data-pr="row"][data-i="1"]').includes("Naive"), false);
  assert.match(m.text(".pr-sub"), / 0 skipped\./);
});

test("a DELETE the server answers with its own reason shows that reason", async () => {
  for (const [error, status, words] of [["locked", 409, /locked/], ["network", 0, /Could not reach/], ["not_found", 404, /no saved Forecast/]]) {
    const m = mount({ api: recordingApi({ deleteForecast: refused(error, status) }) });
    m.sheet.setSession(PLAYER, [savedOn(m, 0)]);
    m.sheet.open({ kind: "q", i: 0 });
    await withdraw(m);
    assert.match(m.text('[data-pr="withdraw-error"]'), words, error);
    assert.equal(m.$('[data-pr="saved"]').hidden, false, error);
  }
});

test("a DELETE with no session offers sign-in and still shows the saved Forecast", async () => {
  const m = mount({ api: recordingApi({ deleteForecast: refused("no_session", 401) }) });
  m.sheet.setSession(PLAYER, [savedOn(m, 0)]);
  m.sheet.open({ kind: "q", i: 0 });
  await withdraw(m);
  assert.equal(m.$('[data-pr="signin"]').getAttribute("href"), SIGN_IN);
  assert.equal(m.$('[data-pr="saved"]').hidden, false);
  assert.match(m.text('[data-pr="account"]'), /^Not signed in/);
});

test("Skip after a withdraw and an edit reads as a skip again", async () => {
  const m = mount();
  m.sheet.setSession(PLAYER, [savedOn(m, 0)]);
  m.sheet.open({ kind: "q", i: 0 });
  await withdraw(m);
  m.$('[data-pr="field-median"]').enter("3.2");
  m.$('[data-pr="field-median"]').blur();
  m.sheet.go({ kind: "q", i: 0 });
  m.$('[data-pr="skip"]').click();
  m.sheet.go({ kind: "q", i: 0 });
  assert.match(m.text('[data-pr="skipped"]'), /^Skipped\./);
});

const reachSkipTip = (m) => {
  m.sheet.open({ kind: "q", i: 0 });
  for (let i = 0; i < 2; i++) m.$('[data-pr="coach-dismiss"]').click();
};

test("the skip tip is the last thing on the screen, after the buttons, so it covers no field and no Edit", () => {
  const m = mount();
  reachSkipTip(m);
  const tip = m.$('[data-pr="coach"]');
  assert.equal(tip.getAttribute("data-mark"), "skip");
  const screen = tip.parentNode.children;
  assert.equal(screen.at(-1), tip);
  assert.equal(screen.at(-2).matches(".pr-nav"), true);
  assert.equal(m.$(".pr-nav").contains(tip), false, "not inside the row of buttons");
});

test("the skip tip is for Skip, so a saved Question 1 does not show it", async () => {
  const m = mount();
  m.sheet.setSession(PLAYER, [savedOn(m, 0)]);
  reachSkipTip(m);
  assert.equal(m.$('[data-pr="coach"]'), null, "Skip is not on screen, so there is nothing to point at");
  await withdraw(m);
  assert.equal(m.$('[data-pr="coach"]'), null, "and a withdraw is the answer the tip was about");
});

test("a click on the map, the top bar or the sheet closes the account menu, and one on its button toggles it", () => {
  const m = mount();
  const map = m.doc.createElement("canvas");
  const bar = m.doc.createElement("button");
  m.doc.body.append(map, bar);
  m.sheet.setSession(PLAYER, []);
  m.sheet.open({ kind: "q", i: 0 });
  const menu = () => m.$('[data-pr="account-menu"]');
  for (const outside of [map, bar, m.$('[data-pr="question"]'), m.$('[data-pr="lock"]')]) {
    m.$('[data-pr="account-open"]').click();
    assert.equal(menu().hidden, false);
    outside.click();
    assert.equal(menu().hidden, true, outside.tagName);
  }
  m.$('[data-pr="account-open"]').click();
  m.$('[data-pr="account-open"]').click();
  assert.equal(menu().hidden, true, "the button toggles it");
  m.$('[data-pr="account-open"]').click();
  m.$('[data-pr="account-menu"]').click();
  assert.equal(menu().hidden, false, "a click inside the menu leaves it to its item");
  m.$('[data-pr="menu-agents"]').click();
  assert.equal(menu().hidden, true, "and the item closes it as it opens its screen");
});

test("a closed sheet leaves no click listener on the page", () => {
  const m = mount();
  m.sheet.open({ kind: "q", i: 0 });
  assert.equal((m.doc.handlers.get("click") ?? []).length, 1);
  m.sheet.close();
  assert.equal((m.doc.handlers.get("click") ?? []).length, 0);
  m.sheet.open({ kind: "q", i: 0 });
  m.sheet.open({ kind: "q", i: 0 });
  assert.equal(m.doc.handlers.get("click").length, 1, "opening twice does not stack it");
});

test("My Agents says exactly what a token can do, which is more than save", async () => {
  const m = mount({ api: recordingApi({ agents: { ok: true, agents: [BOT] } }) });
  await openAgents(m);
  const text = m.text('[data-pr="agents"]');
  assert.match(text, /Its token can save, read and withdraw that Agent's own Forecasts and check its session\./);
  assert.match(text, /It can't manage your account or your other Agents\./);
  assert.equal(text.includes("nothing else"), false);
});

const typed = (m, field, text) => {
  m.$(`[data-pr="field-${field}"]`).enter(text);
  m.$(`[data-pr="field-${field}"]`).blur();
};

test("a negative Low, Median or High on a Series that can't be negative is refused inline and the Draft stays as it was", () => {
  const m = mount();
  const id = m.model.questions[0].id;
  m.sheet.open({ kind: "q", i: 0 });
  m.$('[data-pr="field-median"]').enter("-50");
  assert.equal(m.$('[data-pr="field-error"]').hidden, false);
  assert.match(m.text('[data-pr="field-error"]'), /can't be negative/);
  assert.equal(m.$('[data-pr="field-median"]').getAttribute("aria-invalid"), "true");
  assert.equal(m.drafts.get(id), null, "nothing was stored");
  m.$('[data-pr="field-median"]').blur();
  assert.equal(m.$('[data-pr="field-error"]').hidden, false, "leaving the field keeps the note until the next edit");

  typed(m, "median", "3.5");
  const before = m.drafts.get(id);
  for (const field of ["low", "high", "median"]) {
    m.$(`[data-pr="field-${field}"]`).enter("-1");
    assert.equal(m.$('[data-pr="field-error"]').hidden, false, field);
    assert.deepEqual(m.drafts.get(id), before, `${field} left the Draft unchanged`);
    m.$(`[data-pr="field-${field}"]`).blur();
  }
  typed(m, "low", "0");
  assert.equal(m.drafts.get(id).low, 0, "0 is allowed");
  assert.deepEqual(m.api.calls, []);
});

test("a minus typed over a field's text is half a number: the Draft, its range and its dot stay", () => {
  const m = mount();
  const id = m.model.questions[0].id;
  m.sheet.open({ kind: "q", i: 0 });
  typed(m, "median", "3.5");
  typed(m, "low", "3.2");
  typed(m, "high", "3.9");
  const before = m.drafts.get(id);
  for (const field of ["median", "low", "high"]) {
    const input = m.$(`[data-pr="field-${field}"]`);
    input.enter("-");
    assert.deepEqual(m.drafts.get(id), before, `${field}: "-" changed nothing`);
    assert.equal(m.$('[data-pr="field-error"]').hidden, true, `${field}: half-typed text says nothing`);
    input.enter("-1");
    assert.match(m.text('[data-pr="field-error"]'), /can't be negative/, field);
    input.blur();
    assert.deepEqual(m.drafts.get(id), before, `${field}: leaving the refused value keeps the Draft`);
    assert.equal(m.$('[data-pr="dot"][data-i="0"]').dataset.state, "draft", field);
  }
  assert.deepEqual(
    ["low", "median", "high"].map((f) => m.$(`[data-pr="field-${f}"]`).value), ["3.200", "3.500", "3.900"],
    "the fields show the Draft again");
});

test("leaving a refused value by pressing Next keeps the note above Next in place, and the note goes with the next Question or edit", () => {
  const m = mount();
  m.sheet.open({ kind: "q", i: 0 });
  typed(m, "median", "3.5");
  const field = m.$('[data-pr="field-median"]');
  field.enter("-1");
  assert.equal(m.$('[data-pr="field-error"]').hidden, false);
  field.blur(); // a press on Next takes focus from the field before the click lands
  assert.equal(m.$('[data-pr="field-error"]').hidden, false, "the note above Next stays, so Next does not jump away from the press");
  m.$('[data-pr="next"]').click();
  assert.deepEqual(m.sheet.screen, { kind: "q", i: 1 });
  assert.equal(m.$('[data-pr="field-error"]').hidden, true, "the next Question starts without it");

  m.$('[data-pr="back"]').click();
  m.$('[data-pr="field-median"]').enter("-1");
  m.$('[data-pr="field-median"]').blur();
  typed(m, "median", "3.6");
  assert.equal(m.$('[data-pr="field-error"]').hidden, true, "a valid edit clears it");
});

test("a Series that can be negative takes a negative median", () => {
  const change = { series: { id: "BPS-X", source: "census_permits", source_name: "Census building permits", label: "Housing units permitted", non_negative: false, place: { kind: "county", id: "1", name: "X", state: "CA" }, unit: "change in housing units permitted", decimals: 0, adjustment: "NSA", cadence: "monthly" } };
  const m = mount({ codes: ["CA"], overrides: { CA: change } });
  m.sheet.open({ kind: "q", i: 0 });
  typed(m, "median", "-50");
  assert.equal(m.$('[data-pr="field-error"]').hidden, true);
  assert.equal(m.drafts.get(m.model.questions[0].id).median, -50);
});

test("a packet written before series.source_name, series.label and series.non_negative still opens the sheet, floors at 0 and says so once", () => {
  const codes = ["CA", "FL", "OH"];
  const overrides = Object.fromEntries(codes.map((c) => {
    const { source_name, label, non_negative, ...series } = gasQuestion(c).series;
    return [c, { series }];
  }));
  const warn = mock.method(console, "warn", () => {});
  const m = mount({ codes, overrides });
  assert.deepEqual(warn.mock.calls.map((c) => c.arguments[0]).sort(), [
    "predict: packet 2026-W49 has no series.label on some Questions; reading its default",
    "predict: packet 2026-W49 has no series.non_negative on some Questions; reading its default",
    "predict: packet 2026-W49 has no series.source_name on some Questions; reading its default",
  ]);
  warn.mock.restore();
  codes.forEach((code, i) => {
    m.sheet.open({ kind: "q", i });
    assert.match(m.text('[data-pr="question"]'), new RegExp(`State ${code}`), `Question ${i} renders`);
  });
  m.$('[data-pr="field-median"]').enter("-50");
  assert.match(m.text('[data-pr="field-error"]'), /can't be negative/, "a missing flag reads as the pipeline's default, true");
  m.sheet.open({ kind: "q", i: 0 });
  assert.match(m.text('[data-pr="question"]'), /dollars per gallon in State CA/, "a missing label reads as the unit");
});

const permitsBelowZero = {
  series: { id: "BPS-X", source: "census_permits", source_name: "Census building permits", label: "Housing units permitted", non_negative: true, place: { kind: "county", id: "1", name: "X", state: "CA" }, unit: "housing units permitted", decimals: 0, adjustment: "NSA", cadence: "monthly" },
  naive: { value: -107, period: "2027-01-18", seasonal_year: 2026, years_back: 1 },
  spread: { low: -441, median: -107, high: 216 },
};

test("a click on the chart below 0, where the axis goes to show Naive, is held at 0 on a Series that can't be negative", () => {
  const m = mount({ codes: ["CA"], overrides: { CA: permitsBelowZero } });
  m.sheet.open({ kind: "q", i: 0 });
  const chart = m.$('[data-pr="chart"]');
  assert.ok(Number(chart.getAttribute("data-lo")) < -441, "the axis shows the band");
  chart.getBoundingClientRect = () => ({ left: 0, top: 0, width: 480, height: 250 });
  const slot = m.$('[data-pr="slot"]');
  const x = Number(slot.getAttribute("x")) + 20;
  chart.pointer("pointerdown", { target: slot, clientX: x, clientY: 224 });
  chart.pointer("pointerup", { clientX: x, clientY: 224 });
  assert.equal(m.drafts.get(m.model.questions[0].id).median, 0);
});

const OUT = { player: null, signedIn: false, hasSavedForecast: false };
const X = "<img src=x onerror=window.__xss=1>";

test("a signed-out visitor reads \"Not signed in\" and gets a link that signs in and returns to Review", () => {
  const m = mount();
  m.sheet.open({ kind: "q", i: 0 });
  m.sheet.setSession(OUT, []);
  assert.match(m.text('[data-pr="account"]'), /^Not signed in/);
  const link = m.$('[data-pr="account-signin"]');
  assert.equal(link.tagName, "A");
  assert.equal(link.getAttribute("href"), SIGN_IN);
  assert.equal(m.drafts.ids().length, 0);
  assert.deepEqual(m.api.calls, [], "reading the line sends nothing");
});

test("a signed-in visitor with no Player gets a button to the name form, and the form's own line offers nothing more", () => {
  const m = mount();
  holdDrafts(m, [3.5, null, null]);
  m.sheet.open({ kind: "q", i: 1 });
  m.sheet.setSession(OUT, []); // a first nameless answer may open the name form by itself; a later one never leaves a Question
  m.sheet.setSession(NO_PLAYER, []);
  assert.match(m.text('[data-pr="account"]'), /^Signed in/);
  const button = m.$('[data-pr="account-name"]');
  assert.equal(button.tagName, "BUTTON");
  button.click();
  assert.ok(m.$('[data-pr="signup"]'), "the name form opens");
  assert.match(m.text('[data-pr="account"]'), /^Signed in/);
  assert.equal(m.$('[data-pr="account-name"]'), null);
  assert.equal(m.drafts.ids().length, 1, "the Draft is still on this device");
});

test("a Player's line has no action, and a name that is markup is shown as text", () => {
  const m = mount();
  m.sheet.open({ kind: "q", i: 0 });
  m.sheet.setSession({ player: { id: "p1", kind: "human", name: X }, signedIn: true, hasSavedForecast: false }, []);
  assert.ok(m.text('[data-pr="account"]').includes(X), "the name is on the line, as text");
  assert.equal(m.$('[data-pr="account"]').children.length, 0, "no element came out of the name");
  assert.equal(m.$('[data-pr="account-signin"]'), null);
  assert.equal(m.$('[data-pr="account-name"]'), null);
});

test("once the Turn has locked the account line offers no action to a signed-out or nameless visitor", () => {
  for (const [session, want] of [[OUT, "Not signed in"], [NO_PLAYER, "Signed in with GitHub"]]) {
    const m = mount();
    m.sheet.open({ kind: "q", i: 0 });
    m.sheet.setSession(OUT, []);
    m.sheet.setSession(session, []);
    assert.ok(m.$('[data-pr="account-signin"]') || m.$('[data-pr="account-name"]'), "open Turn: an action");
    m.clock.now = LOCK + 1000;
    m.sheet.tick();
    assert.equal(m.text('[data-pr="account"]'), want);
    assert.equal(m.$('[data-pr="account-signin"]'), null);
    assert.equal(m.$('[data-pr="account-name"]'), null);
  }
});

const bar = (m) => {
  const el = m.$('[data-pr="bar"]');
  return el && !el.hidden ? el : null;
};
/** What the bar says that a Player acts on: its state, and how many Drafts, saved and failed Forecasts it counts. */
const barFacts = (m) => {
  const el = bar(m);
  if (!el) return null;
  const said = el.querySelector(".pr-bar-msg").textContent;
  const count = (re) => Number(re.exec(said)?.[1] ?? 0);
  return { state: el.dataset.state, drafts: count(/(\d+) drafts?\b/), saved: count(/(\d+) saved\b/), failed: count(/(\d+) Forecasts?\b/) };
};
const barText = (m) => bar(m)?.querySelector(".pr-bar-msg")?.textContent ?? null;
const TEN = ["CA", "FL", "OH", "TX", "NY", "WA", "OR", "NV", "UT", "AZ"];

test("a signed-out visitor finds one message and one sign-in button at the foot of every Question and of Review", () => {
  const m = mount();
  holdDrafts(m, [3.5, 3.6, 3.7]);
  m.sheet.open({ kind: "q", i: 0 });
  for (const screen of [{ kind: "q", i: 0 }, { kind: "q", i: 2 }, { kind: "review" }]) {
    m.sheet.go(screen);
    assert.deepEqual(barFacts(m), { state: "todo", drafts: 3, saved: 0, failed: 0 }, JSON.stringify(screen));
    const links = m.dock.querySelectorAll('[data-pr="signin"]');
    assert.equal(links.length, 1, "the bar holds the only sign-in on the screen body");
    assert.equal(links[0].getAttribute("href"), SIGN_IN);
  }
  const sheet = m.$('[data-pr="sheet"]');
  assert.equal(sheet.children.at(-1), bar(m), "the bar is the foot of the sheet");
  assert.equal(m.$('[data-pr="body"]').contains(bar(m)), false, "so the body scrolls above it");
  assert.equal(m.drafts.ids().length, 3, "the Drafts are still on this device");
  assert.deepEqual(m.api.calls, []);
});

test("a signed-in visitor with no Player is offered the name form by the bar, which then gives way to it", () => {
  const m = mount();
  holdDrafts(m, [3.5, null, null]);
  m.sheet.open({ kind: "q", i: 1 });
  m.sheet.setSession(OUT, []);
  m.sheet.setSession(NO_PLAYER, []);
  assert.deepEqual(barFacts(m), { state: "todo", drafts: 1, saved: 0, failed: 0 });
  assert.equal(m.text('[data-pr="finish-signup"]'), "Choose your name");
  m.$('[data-pr="finish-signup"]').click();
  assert.ok(m.$('[data-pr="signup"]'), "the name form opens");
  assert.equal(bar(m), null, "the form has no bar");
  assert.equal(m.$('[data-pr="finish-signup"]'), null);
  assert.equal(m.drafts.ids().length, 1);
});

test("a Player saves from the bar on a Question, and the visitor stays on that Question", async () => {
  const m = mount();
  m.sheet.setSession(PLAYER, []);
  holdDrafts(m, [3.5, 3.6, 3.7]);
  m.sheet.open({ kind: "q", i: 1 });
  assert.deepEqual(barFacts(m), { state: "todo", drafts: 3, saved: 0, failed: 0 });
  assert.equal(m.text('[data-pr="save"]'), "Save 3 Forecasts");
  m.$('[data-pr="save"]').click();
  assert.equal(m.text('[data-pr="save"]'), "Saving…");
  assert.ok(m.$('[data-pr="save"]').disabled, "a second press has nothing to land on");
  await settle();
  assert.equal(m.api.named("saveForecast").length, 3);
  assert.deepEqual(m.sheet.screen, { kind: "q", i: 1 }, "Save did not route through Review");
  assert.deepEqual(barFacts(m), { state: "done", drafts: 0, saved: 3, failed: 0 });
  assert.equal(m.$('[data-pr="save"]'), null, "everything answered is saved, so nothing is left to press");
  assert.equal(bar(m).dataset.state, "done");
  assert.equal(m.drafts.ids().length, 0);
});

test("with ten Questions answered the bar reads 10 saved, and an edit of one adds a draft to be saved again", async () => {
  const m = mount({ codes: TEN });
  m.sheet.setSession(PLAYER, []);
  holdDrafts(m, TEN.map((_, i) => 3 + i / 10));
  m.sheet.open({ kind: "review" });
  assert.deepEqual(barFacts(m), { state: "todo", drafts: 10, saved: 0, failed: 0 });
  assert.equal(m.dock.querySelectorAll('[data-pr="save"]').length, 1, "Review has one Save");
  await save(m);
  assert.deepEqual(barFacts(m), { state: "done", drafts: 0, saved: 10, failed: 0 });
  assert.equal(m.$('[data-pr="save"]'), null);
  m.sheet.go({ kind: "q", i: 4 });
  m.$('[data-pr="edit-saved"]').click();
  assert.deepEqual(barFacts(m), { state: "todo", drafts: 1, saved: 10, failed: 0 }, "the edited Forecast is still saved on the site until it is saved again");
  assert.equal(m.text('[data-pr="save"]'), "Save 1 Forecast");
});

test("a Player with nothing answered is told to answer a Question, and is offered no button", () => {
  const m = mount();
  m.sheet.setSession(PLAYER, []);
  m.sheet.open({ kind: "q", i: 0 });
  assert.deepEqual(barFacts(m), { state: "todo", drafts: 0, saved: 0, failed: 0 });
  assert.equal(bar(m).querySelectorAll("button, a").length, 0);
  m.$('[data-pr="field-median"]').enter("3.5");
  m.$('[data-pr="field-median"]').blur();
  assert.deepEqual(barFacts(m), { state: "todo", drafts: 1, saved: 0, failed: 0 }, "the bar follows the Draft as it is typed");
  assert.equal(m.text('[data-pr="save"]'), "Save 1 Forecast");
});

test("a refused save is counted in the bar, the rows keep their reasons, and Save tries again", async () => {
  const ok = { ok: true, version: 7, receipt: "ab12".padEnd(64, "0") };
  const m = mount({ api: recordingApi({ saveForecast: (q) => (q === turnOf().questions[1].id ? refused("bad_forecast", 422) : ok) }) });
  m.sheet.setSession(PLAYER, []);
  holdDrafts(m, [3.5, 3.6, 3.7]);
  m.sheet.open({ kind: "q", i: 0 });
  await save(m);
  assert.deepEqual(barFacts(m), { state: "error", drafts: 0, saved: 0, failed: 1 });
  assert.equal(bar(m).dataset.state, "error");
  assert.equal(m.text('[data-pr="save"]'), "Save 1 Forecast");
  m.sheet.go({ kind: "review" });
  assert.equal(m.$('[data-pr="row"][data-i="1"]').dataset.state, "error", "the row still carries its own reason");
  assert.match(m.text('[data-pr="row"][data-i="1"]'), /not saved:/);
  assert.equal(m.dock.querySelectorAll('[data-pr="save"]').length, 1);
});

test("the bar is on a Question or Review of an open Turn only: not on the name form, Rules, the account screens or a locked Turn", () => {
  const m = mount();
  m.sheet.setSession(PLAYER, []);
  holdDrafts(m, [3.5, null, null]);
  m.sheet.open({ kind: "q", i: 0 });
  assert.ok(bar(m));
  for (const screen of [{ kind: "rules" }, { kind: "agents" }, { kind: "delete" }]) {
    m.sheet.go(screen);
    assert.equal(bar(m), null, screen.kind);
    assert.equal(m.$('[data-pr="save"]'), null, screen.kind);
  }
  m.sheet.go({ kind: "q", i: 0 });
  assert.ok(bar(m), "back on a Question it returns");
  m.clock.now = LOCK + 1000;
  m.sheet.tick();
  assert.ok(m.$('[data-pr="locked"]'));
  assert.equal(bar(m), null, "after the Lock there is nothing to save");
  assert.equal(m.$('[data-pr="save"]'), null);

  for (const session of [OUT, NO_PLAYER]) {
    const late = mount();
    late.sheet.setSession(OUT, []);
    late.sheet.setSession(session, []);
    late.sheet.open({ kind: "q", i: 0 });
    assert.ok(bar(late));
    late.clock.now = LOCK + 1000;
    late.sheet.tick();
    assert.equal(bar(late), null);
    assert.equal(late.$('[data-pr="signin"]'), null);
    assert.equal(late.$('[data-pr="finish-signup"]'), null);
  }
});

test("a lost session turns the bar back into the way to sign in, with the Drafts kept", async () => {
  const m = mount({ api: recordingApi({ saveForecast: () => refused("no_session", 401) }) });
  m.sheet.setSession(PLAYER, []);
  holdDrafts(m, [3.5, null, null]);
  m.sheet.open({ kind: "q", i: 0 });
  await save(m);
  assert.equal(m.$('[data-pr="save"]'), null);
  assert.ok(m.$('[data-pr="signin"]'), "the bar offers sign-in again");
  assert.deepEqual(barFacts(m), { state: "todo", drafts: 1, saved: 0, failed: 0 });
  assert.equal(m.drafts.ids().length, 1);
});

// --- a session that could not be read ---------------------------------------------------------------------------------

test("a session that could not be read is not signed out: the sheet says so, keeps the Drafts and offers no sign-in", () => {
  const m = mount();
  holdDrafts(m, [3.5, 3.6, null]);
  m.sheet.open({ kind: "q", i: 0 });
  m.sheet.setSessionError("network");
  for (const screen of [{ kind: "q", i: 0 }, { kind: "review" }]) {
    m.sheet.go(screen);
    assert.doesNotMatch(m.text('[data-pr="account"]'), /Not signed in/, JSON.stringify(screen));
    assert.equal(m.text('[data-pr="account"]'), "Could not check your account · Try again");
    assert.equal(barFacts(m).drafts, 2, "the bar counts the Drafts kept on this device");
    assert.ok(barText(m).includes(errorText("network")), "the bar says why, in the words the sheet owns for a network failure");
    assert.equal(m.$('[data-pr="save-error"]').getAttribute("role"), "alert", "the bar uses the save error's alert");
    assert.equal(m.$('[data-pr="signin"]'), null);
    assert.equal(m.$('[data-pr="account-signin"]'), null);
    assert.equal(m.$('[data-pr="save"]'), null, "nothing can be saved until the account is known");
  }
  assert.match(m.text('[data-pr="row"][data-i="0"]'), /median 3\.500/, "Review still lists the Draft");
  assert.equal(m.drafts.ids().length, 2);
  assert.deepEqual(m.api.calls, []);
});

test("each way a read can fail has its own words, and a session the Worker says ended is plain signed out", () => {
  for (const [error, words] of [["timeout", /took too long/], ["internal", /The server failed/], ["http_502", /Something went wrong \(http_502\)/]]) {
    const m = mount();
    m.sheet.open({ kind: "q", i: 0 });
    m.sheet.setSessionError(error);
    assert.match(barText(m), words, error);
  }
  const ended = mount();
  ended.sheet.open({ kind: "q", i: 0 });
  ended.sheet.setSessionError("no_session");
  assert.equal(ended.text('[data-pr="account"]'), "Not signed in · Sign in with GitHub to save");
});

test("Try again asks once, says it is checking, and a good answer puts the signed-in sheet back with the Drafts", () => {
  let asked = 0;
  const m = mount({ onRetrySession: () => asked++ });
  holdDrafts(m, [3.5, null, null]);
  m.sheet.open({ kind: "review" });
  m.sheet.setSessionError("network");
  m.$('[data-pr="retry"]').click();
  m.$('[data-pr="retry"]')?.click();
  assert.equal(asked, 1, "a second press while checking asks nothing more");
  assert.equal(m.text('[data-pr="account"]'), "Checking your account…");
  assert.equal(m.$('[data-pr="retry"]').hasAttribute("disabled"), true);

  m.sheet.setSessionError("network");
  assert.equal(m.text('[data-pr="account"]'), "Could not check your account · Try again", "a second failure is shown the same way");
  m.$('[data-pr="account-retry"]').click();
  assert.equal(asked, 2);

  m.sheet.setSession(PLAYER, []);
  assert.equal(m.text('[data-pr="account"]'), "Signed in as Ada");
  assert.equal(m.$('[data-pr="retry"]'), null);
  assert.equal(m.text('[data-pr="save"]'), "Save 1 Forecast");
  assert.equal(m.drafts.ids().length, 1);
});

test("a visitor back from GitHub whose first read failed still gets the name form when the retry answers", () => {
  const m = mount();
  m.sheet.open({ kind: "q", i: 0 });
  m.sheet.setSessionError("network");
  m.sheet.setSession(NO_PLAYER, []);
  assert.ok(m.$('[data-pr="signup"]'), "the name form opens on the first answer that is not an error");
});
