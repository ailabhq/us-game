import { test } from "node:test";
import assert from "node:assert/strict";
import { agentForecastsHtml, agentRowHtml, errorHtml, errorText, HONOUR_LINE, menuChoice, refusalHtml, refusalText, signupHtml, tokenPanelHtml } from "./account.js";
import { esc } from "../../format.js";
import { createApi, parseSession } from "./api.js";
import { createCoach } from "./coach.js";
import { createDrafts } from "./drafts.js";
import { memoryStorage } from "../../storage.js";
import { reviewRowHtml, reviewValue } from "./review.js";
import { draftOfSaved, saveDrafts, saveLabel } from "./save-bar.js";

const X = "<img src=x onerror=window.__xss=1>";
const LOCK = Date.parse("2026-11-30T05:00:00.000Z");
const NOW = Date.parse("2026-11-28T12:00:00.000Z");

const questions = ["a", "b", "c", "d"].map((id) => ({ id: `EIA-${id}/2026-11-30`, series: { decimals: 2 } }));

function holding(...medians) {
  const drafts = createDrafts({ storage: memoryStorage(), turn: "2026-W49", lockAt: LOCK, now: () => NOW });
  medians.forEach((m, i) => m !== null && drafts.set(questions[i].id, { median: m, low: m - 0.1, high: m + 0.1 }));
  return drafts;
}

/** An api whose saves answer from `answers`, a map of Question id to {ok, ...}; anything else saves as version 1. */
function fakeApi(answers = {}) {
  const sent = [];
  return {
    sent,
    async saveForecast(question, fields) {
      sent.push({ question, fields });
      return answers[question] ?? { ok: true, version: 4, receipt: `${question.length}fa9`.padEnd(64, "0") };
    },
  };
}

test("the Save button counts the Drafts: Save 3 Forecasts", () => {
  assert.equal(saveLabel(3), "Save 3 Forecasts");
  assert.equal(saveLabel(1), "Save 1 Forecast");
  assert.equal(saveLabel(10), "Save 10 Forecasts");
});

test("saving sends one PUT per Draft, in the Forecast's own numbers, and skips Questions with no Draft", async () => {
  const drafts = holding(3.5, null, 4.1);
  const api = fakeApi();
  const { attempted, failed } = await saveDrafts({ questions, drafts, saved: new Map(), api });
  assert.equal(attempted, 2);
  assert.equal(failed.size, 0);
  assert.deepEqual(api.sent.map((s) => s.question).sort(), [questions[0].id, questions[2].id]);
  assert.deepEqual(api.sent.find((s) => s.question === questions[0].id).fields, { low: 3.4, median: 3.5, high: 3.6 });
});

test("a Draft with no range saves with low and high at the median", async () => {
  const drafts = createDrafts({ storage: memoryStorage(), turn: "2026-W49", lockAt: LOCK, now: () => NOW });
  drafts.set(questions[0].id, { median: 3.5, low: null, high: null });
  const api = fakeApi();
  await saveDrafts({ questions, drafts, saved: new Map(), api });
  assert.deepEqual(api.sent[0].fields, { low: 3.5, median: 3.5, high: 3.5 });
});

test("a Draft is cleared only after its save succeeded, and the saved Forecast takes its place", async () => {
  const drafts = holding(3.5, 3.6);
  const saved = new Map();
  const { failed } = await saveDrafts({ questions, drafts, saved, api: fakeApi() });
  assert.equal(failed.size, 0);
  assert.deepEqual(drafts.ids(), []);
  assert.deepEqual([...saved.keys()].sort(), [questions[0].id, questions[1].id]);
  const f = saved.get(questions[0].id);
  assert.deepEqual([f.low, f.median, f.high, f.version], [3.4, 3.5, 3.6, 4], "the version is the one the server answered");
  assert.equal(typeof f.receipt, "string");
});

test("a failed PUT keeps its Draft and names its error, and the others still save", async () => {
  const drafts = holding(3.5, 3.6, 3.7);
  const saved = new Map();
  const api = fakeApi({ [questions[1].id]: { ok: false, status: 422, error: "bad_forecast" } });
  const { attempted, failed } = await saveDrafts({ questions, drafts, saved, api });
  assert.equal(attempted, 3);
  assert.deepEqual([...failed], [[questions[1].id, "bad_forecast"]]);
  assert.deepEqual(drafts.ids(), [questions[1].id], "only the failed Draft is left");
  assert.deepEqual(drafts.get(questions[1].id), { median: 3.6, low: 3.5, high: 3.7 }, "and it is unchanged");
  assert.deepEqual([...saved.keys()].sort(), [questions[0].id, questions[2].id], "two rows have a receipt");
});

test("a save that never reaches the server keeps every Draft", async () => {
  const drafts = holding(3.5, 3.6);
  const down = { ok: false, status: 0, error: "network" };
  const { failed } = await saveDrafts({ questions, drafts, saved: new Map(), api: fakeApi({ [questions[0].id]: down, [questions[1].id]: down }) });
  assert.equal(failed.size, 2);
  assert.equal(drafts.ids().length, 2);
});

test("a Draft the visitor changed while its save was in flight is kept", async () => {
  const drafts = holding(3.5);
  const slow = {
    async saveForecast() {
      drafts.set(questions[0].id, { median: 9, low: null, high: null });
      return { ok: true, version: 5, receipt: "abcd" };
    },
  };
  const saved = new Map();
  await saveDrafts({ questions, drafts, saved, api: slow });
  assert.deepEqual(drafts.get(questions[0].id), { median: 9, low: null, high: null });
  assert.equal(saved.get(questions[0].id).median, 3.5, "the version the server holds is the one that was sent");
});

test("a saved Forecast becomes a Draft to edit, without a range it did not have", () => {
  assert.deepEqual(draftOfSaved({ low: 3.4, median: 3.5, high: 3.6 }), { median: 3.5, low: 3.4, high: 3.6 });
  assert.deepEqual(draftOfSaved({ low: 3.5, median: 3.5, high: 3.5 }), { median: 3.5, low: null, high: null });
});

test("a Draft says it is not saved on the refusal screen, and why when a save was refused", () => {
  const draft = { median: 3.8, low: null, high: null };
  assert.equal(reviewValue({ draft, decimals: 3, notSaved: true }), "median 3.800 · not saved");
  assert.equal(reviewValue({ draft, decimals: 3, error: errorText("bad_forecast") }), `median 3.800 · not saved: ${errorText("bad_forecast")}`);
  assert.equal(reviewValue({ draft, decimals: 3 }), "median 3.800");
});

test("a Review row's value is the Draft, else Skip, else the saved Forecast, else Naive", () => {
  const saved = { low: 3.6, median: 3.7, high: 3.9, version: 2, receipt: "abcd1234" };
  const d = { median: 3.8, low: null, high: null };
  assert.equal(reviewValue({ draft: d, skipped: true, saved, decimals: 3 }), "median 3.800");
  assert.equal(reviewValue({ draft: null, skipped: true, saved, decimals: 3 }), "Saved median 3.700 (3.600 to 3.900) · v2 · receipt abcd…", "a saved Forecast outranks a skip marker from another device");
  assert.equal(reviewValue({ draft: null, skipped: true, saved: undefined, decimals: 3 }), "Skipped → Naive");
  assert.equal(reviewValue({ draft: null, skipped: false, saved, decimals: 3 }), "Saved median 3.700 (3.600 to 3.900) · v2 · receipt abcd…");
  assert.equal(reviewValue({ draft: null, skipped: false, saved: undefined, decimals: 3 }), "Not answered → Naive");
});

test("a Review row never lets a saved Forecast's text become markup", () => {
  const question = { id: "EIA-BOSTON/2026-11-30", label: "Gasoline", placeName: "Boston", period: "2026-11-30" };
  const saved = { low: X, median: 3.7, high: 3.9, version: X, receipt: X };
  const value = reviewValue({ draft: null, skipped: false, saved, decimals: 3 });
  assert.ok(value.includes("<img"), "the value text is plain, so the row has to escape it");
  const html = reviewRowHtml(question, 0, "saved", value);
  assert.equal(html.includes("<img"), false, "no element comes out of the value");
  assert.ok(html.includes("&lt;img src=x onerror=window.__xss=1&gt;"));
  assert.equal(reviewRowHtml({ ...question, label: X, placeName: X }, 0, "none", "x").includes("<img"), false);
});

test("the strip shows only while the Player has never saved a Forecast", () => {
  const coach = createCoach({ storage: memoryStorage() });
  assert.equal(coach.stripVisible(), true);
  assert.equal(coach.stripVisible(false), true);
  assert.equal(coach.stripVisible(true), false, "a saved Forecast ends it on every device");
  coach.noteDraft();
  assert.equal(coach.stripVisible(false), false, "and a Draft ends it on this one");
});

test("the session endpoint's three shapes", () => {
  assert.deepEqual(parseSession({ player: null }), { player: null, signedIn: false, hasSavedForecast: false });
  assert.deepEqual(parseSession({ player: null, signed_in: true }), { player: null, signedIn: true, hasSavedForecast: false });
  assert.deepEqual(parseSession({ player: { id: "p", kind: "human", display_name: "Ada" }, has_saved_forecast: true }), {
    player: { id: "p", kind: "human", name: "Ada" }, signedIn: true, hasSavedForecast: true,
  });
});

// --- api.js against a fake fetch ----------------------------------------------------------------------------------

function fakeFetch(handler) {
  const calls = [];
  const fetchFn = async (path, init) => {
    calls.push({ path, init });
    const { status = 200, body = null } = await handler(path, init);
    return { ok: status >= 200 && status < 300, status, json: async () => { if (body === null) throw new Error("no body"); return body; } };
  };
  return { fetchFn, calls };
}

test("a save is a JSON PUT to the Question's path, and its answer is the version and receipt", async () => {
  const { fetchFn, calls } = fakeFetch(() => ({ body: { version: 2, receipt: "3fa9c0", server_time: "t" } }));
  const res = await createApi({ fetchFn }).saveForecast("EIA-CA/2026-12-07", { low: 2.47, median: 2.5, high: 2.54, extra: "no" });
  assert.deepEqual(res, { ok: true, version: 2, receipt: "3fa9c0" });
  assert.equal(calls[0].path, "/api/forecasts/EIA-CA/2026-12-07");
  assert.equal(calls[0].init.method, "PUT");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.deepEqual(JSON.parse(calls[0].init.body), { low: 2.47, median: 2.5, high: 2.54 });
});

test("a refused write answers the Worker's error code, and a dead network answers network", async () => {
  const refused = fakeFetch(() => ({ status: 422, body: { error: "bad_forecast" } }));
  assert.deepEqual(await createApi({ fetchFn: refused.fetchFn }).saveForecast("S/2026-01", { low: 1, median: 2, high: 3 }), { ok: false, status: 422, error: "bad_forecast" });
  const html = fakeFetch(() => ({ status: 502 }));
  assert.equal((await createApi({ fetchFn: html.fetchFn }).saveForecast("S/2026-01", { low: 1, median: 2, high: 3 })).error, "http_502");
  const down = createApi({ fetchFn: async () => { throw new TypeError("offline"); } });
  assert.deepEqual(await down.saveForecast("S/2026-01", { low: 1, median: 2, high: 3 }), { ok: false, status: 0, error: "network" });
});

test("a withdraw is a JSON DELETE to the Question's path, and its answer is the tombstone's version", async () => {
  const { fetchFn, calls } = fakeFetch(() => ({ body: { version: 8, server_time: "t" } }));
  const res = await createApi({ fetchFn }).deleteForecast("EIA-CA/2026-12-07");
  assert.deepEqual(res, { ok: true, version: 8 });
  assert.equal(calls[0].path, "/api/forecasts/EIA-CA/2026-12-07");
  assert.equal(calls[0].init.method, "DELETE");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.equal(calls[0].init.body, undefined);
  const gone = fakeFetch(() => ({ status: 404, body: { error: "not_found" } }));
  assert.deepEqual(await createApi({ fetchFn: gone.fetchFn }).deleteForecast("S/2026-01"), { ok: false, status: 404, error: "not_found" });
});

test("writes with no body still say they are JSON, because the Worker refuses a cookie write that is not", async () => {
  const { fetchFn, calls } = fakeFetch(() => ({ body: { agent: { id: "a", display_name: "Bot", created_at: "t", retired_at: "r" } } }));
  const api = createApi({ fetchFn });
  await api.retireAgent("a b");
  assert.equal(calls[0].path, "/api/agents/a%20b/retire");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.equal(calls[0].init.body, undefined);
  const del = fakeFetch(() => ({ status: 204 }));
  assert.deepEqual(await createApi({ fetchFn: del.fetchFn }).deleteAccount(), { ok: true });
  assert.equal(del.calls[0].init.method, "DELETE");
  assert.equal(del.calls[0].init.headers["Content-Type"], "application/json");
});

test("a session read answers the parsed session, and a host with no Worker reads as signed out", async () => {
  const player = fakeFetch(() => ({ body: { player: { id: "p", kind: "human", display_name: "Ada" }, has_saved_forecast: true } }));
  assert.deepEqual(await createApi({ fetchFn: player.fetchFn }).session(), {
    ok: true, session: { player: { id: "p", kind: "human", name: "Ada" }, signedIn: true, hasSavedForecast: true },
  });
  assert.equal(player.calls[0].init.credentials, "same-origin");
  const signedOut = { ok: true, session: { player: null, signedIn: false, hasSavedForecast: false } };
  const noWorker = fakeFetch(() => ({ status: 404 }));
  assert.deepEqual(await createApi({ fetchFn: noWorker.fetchFn }).session(), signedOut);
  const page = async () => ({ ok: true, status: 200, json: async () => JSON.parse("<!doctype html>") });
  assert.deepEqual(await createApi({ fetchFn: page }).session(), signedOut, "the host's own page for a path it does not have");
});

test("a read that fails is an error, never a signed-out visitor or an empty list", async () => {
  for (const [what, fetchFn, error] of [
    ["a 500 the Worker explained", fakeFetch(() => ({ status: 500, body: { error: "internal" } })).fetchFn, "internal"],
    ["a 503 page", fakeFetch(() => ({ status: 503 })).fetchFn, "http_503"],
    ["a 401", fakeFetch(() => ({ status: 401, body: { error: "no_session" } })).fetchFn, "no_session"],
    ["a dead network", async () => { throw new TypeError("offline"); }, "network"],
  ]) {
    const api = createApi({ fetchFn });
    assert.deepEqual(await api.session(), { ok: false, error }, `session: ${what}`);
    assert.deepEqual(await api.forecasts("2026-W49"), { ok: false, error }, `forecasts: ${what}`);
    assert.deepEqual(await api.agents(), { ok: false, error }, `agents: ${what}`);
  }
});

test("the saved Forecasts of a Turn are asked for by Turn and answered as the sheet reads them", async () => {
  const { fetchFn, calls } = fakeFetch(() => ({ body: { forecasts: [{ question: "EIA-CA/2026-12-07", low: 1, median: 2, high: 3, version: 4, receipt: "r", extra: "no" }] } }));
  assert.deepEqual(await createApi({ fetchFn }).forecasts("2026-W50"), {
    ok: true, forecasts: [{ question: "EIA-CA/2026-12-07", low: 1, median: 2, high: 3, version: 4, receipt: "r" }],
  });
  assert.equal(calls[0].path, "/api/forecasts?turn=2026-W50");
});

test("registering sends the display name and answers the new session", async () => {
  const { fetchFn, calls } = fakeFetch(() => ({ status: 201, body: { player: { id: "p1", kind: "human", display_name: "Ada" }, has_saved_forecast: false } }));
  const res = await createApi({ fetchFn }).register("Ada");
  assert.deepEqual(JSON.parse(calls[0].init.body), { display_name: "Ada" });
  assert.deepEqual(res, { ok: true, session: { player: { id: "p1", kind: "human", name: "Ada" }, signedIn: true, hasSavedForecast: false } });
  const taken = fakeFetch(() => ({ status: 409, body: { error: "name_taken" } }));
  assert.equal((await createApi({ fetchFn: taken.fetchFn }).register("Ada")).error, "name_taken");
});

test("creating an Agent sends the attestation as given, and the token comes back once", async () => {
  const { fetchFn, calls } = fakeFetch(() => ({ status: 201, body: { agent: { id: "a1", kind: "agent", display_name: "Bot", created_at: "2026-11-28T00:00:00.000Z", retired_at: null }, token: "T".repeat(43) } }));
  const res = await createApi({ fetchFn }).createAgent("Bot", true);
  assert.deepEqual(JSON.parse(calls[0].init.body), { name: "Bot", attested: true });
  assert.equal(res.token.length, 43);
  assert.deepEqual(res.agent, { id: "a1", name: "Bot", createdAt: "2026-11-28T00:00:00.000Z", retiredAt: null });
});

// --- account.js ---------------------------------------------------------------------------------------------------

test("the sign-up screen prefills the name, escaped, and carries the honour line as plain text beside a link to the Rules, never a tick box", () => {
  const html = signupHtml({ name: `Ada "${X}"`, error: null, busy: false });
  const links = [...html.matchAll(/<a [^>]*href="#turn=rules"[^>]*>([^<]*)<\/a>/g)];
  assert.equal(links.length, 1, "one link to the Rules");
  assert.equal(links[0][1].includes(HONOUR_LINE), false, "the honour line is not the link's text");
  assert.ok(html.includes(HONOUR_LINE));
  assert.equal(html.includes('type="checkbox"'), false);
  assert.equal(html.includes("<img"), false);
  assert.ok(html.includes("&lt;img src=x onerror=window.__xss=1&gt;"));
  assert.ok(html.includes('maxlength="40"'));
});

test("a name conflict shows on the form as a message of its own, not the code", () => {
  const alert = (error) => /<p [^>]*data-pr="signup-error"([^>]*)>([^<]*)<\/p>/.exec(signupHtml({ name: "ada", error, busy: false }));
  const [, attrs, said] = alert("name_taken");
  assert.equal(attrs.includes("hidden"), false, "the alert is shown");
  assert.ok(/[a-z]{3,} [a-z]{2,}/i.test(said), `words a visitor can read: ${said}`);
  assert.equal(said.includes("name_taken"), false, "the server's code is not what the visitor reads");
  assert.notEqual(said, alert("name_reserved")[2], "a taken name is told apart from a reserved one");
  assert.ok(signupHtml({ name: "ada", error: "name_taken", busy: false }).includes('aria-invalid="true"'));
  const quiet = alert(null);
  assert.ok(quiet[1].includes("hidden") && quiet[2] === "", "no error, no message");
  assert.equal(signupHtml({ name: "ada", error: null, busy: false }).includes("aria-invalid"), false);
});

test("the refusal says the date the account can join, and offers the Warm-up Scenario first when it exists", () => {
  const { title } = refusalText("account_too_new", "2026-12-12T09:30:00.000Z");
  assert.match(title, /12 Dec 2026/, "the date the account can join");
  const undated = refusalText("account_too_new", "not a date").title;
  assert.notEqual(undated, title, "no date to give, so none is made up");
  assert.doesNotMatch(undated, /Invalid|NaN|undefined|1970/);
  assert.match(undated, /[a-z]{3,} [a-z]{2,}/i, "and it is still said in words");
  const rows = `<li>row</li>`;
  const withScenario = refusalHtml({ reason: "account_too_new", joinsAt: "2026-12-12T09:30:00.000Z", rowsHtml: rows, hasScenarios: true });
  assert.ok(withScenario.includes('data-pr="warmup-play"'));
  assert.ok(withScenario.indexOf('data-pr="warmup-play"') < withScenario.indexOf("<ol"), "the action comes before the Drafts");
  assert.match(withScenario, /not saved/, "the Drafts are said to be unsaved");
  assert.equal(refusalHtml({ reason: "account_too_new", joinsAt: null, rowsHtml: rows, hasScenarios: false }).includes("Warm-up"), false);
  assert.equal(refusalHtml({ reason: "access_denied", joinsAt: null, rowsHtml: rows, hasScenarios: true }).includes("Warm-up"), false);
  assert.ok(refusalText("account_deleted").title.includes("deleted"));
});

test("the refusal talks of a Scenario only where the button to play one is on screen, and never says practise", () => {
  const base = { reason: "account_too_new", joinsAt: "2026-12-12T09:30:00.000Z", rowsHtml: "" };
  const withIndex = refusalHtml({ ...base, hasScenarios: true });
  const without = refusalHtml({ ...base, hasScenarios: false });
  assert.ok(withIndex.includes('data-pr="warmup-play"'));
  const said = refusalText("account_too_new", base.joinsAt, true).body;
  assert.match(said, /Scenario/, "the line about a Scenario comes with the button");
  assert.ok(withIndex.includes(esc(said)));
  assert.equal(without.includes("warmup-play"), false);
  assert.equal(/scenario/i.test(without), false, "no button, no sentence about one");
  assert.ok(without.includes(esc(refusalText("account_too_new", base.joinsAt, false).body)), "the rest of the reason is still given");
  for (const html of [withIndex, without, refusalHtml({ ...base, reason: "account_deleted", hasScenarios: true })]) {
    assert.equal(/practi[sc]e|replay|training|tutorial/i.test(html), false, "GLOSSARY.md lists these as terms to avoid for a Scenario");
  }
});

test("the refusal never writes the reason it was handed as markup", () => {
  assert.equal(refusalHtml({ reason: X, joinsAt: X, rowsHtml: "", hasScenarios: false }).includes("<img"), false);
});

test("the account menu offers My Agents and Delete account", () => {
  assert.equal(menuChoice("menu-agents"), "agents");
  assert.equal(menuChoice("menu-delete"), "delete");
  assert.equal(menuChoice("save"), null);
});

test("an Agent's name, id and dates never become markup", () => {
  const agent = { id: X, name: X, createdAt: "2026-11-28T00:00:00.000Z", retiredAt: null };
  const html = agentRowHtml(agent, { open: true, forecastsHtml: agentForecastsHtml([], []), confirm: false, busy: false });
  assert.equal(html.includes("<img"), false);
  assert.ok(html.includes("&lt;img"));
});

test("an active Agent can rotate and retire, and a retired one can only be read", () => {
  const active = { id: "a", name: "Bot", createdAt: "2026-11-28T00:00:00.000Z", retiredAt: null };
  const retired = { ...active, id: "r", retiredAt: "2026-11-29T00:00:00.000Z" };
  const live = agentRowHtml(active, { open: false, confirm: false, busy: false });
  assert.ok(live.includes('data-pr="agent-rotate"') && live.includes('data-pr="agent-retire"'));
  const done = agentRowHtml(retired, { open: false, confirm: false, busy: false });
  assert.equal(done.includes("agent-rotate") || done.includes("agent-retire"), false);
  assert.ok(done.includes("retired 29 Nov 2026"));
  const asking = agentRowHtml(active, { open: false, confirm: true, busy: false });
  assert.ok(asking.includes('data-pr="agent-retire-yes"') && asking.includes('data-pr="agent-retire-no"'));
});

test("an Agent's Forecasts read as text with nothing to edit, and its model and receipt are escaped", () => {
  const qs = [{ id: "EIA-CA/2026-12-07", label: "Regular gasoline price", placeName: "California", period: "2026-12-07", series: { decimals: 3 } }];
  const forecasts = [
    { question: "EIA-CA/2026-12-07", low: 2.47, median: 2.5, high: 2.54, version: 1, receipt: "3fa9deadbeef", model: X },
    { question: X, low: 1, median: 1, high: 1, version: X, receipt: X, model: null },
  ];
  const html = agentForecastsHtml(forecasts, qs);
  assert.ok(html.includes("median 2.500 (2.470 to 2.540) · v1 · receipt 3fa9…"));
  assert.equal(html.includes("<img"), false);
  assert.equal(/<(button|input|a|textarea|select)\b/.test(html), false, "no control to edit or save with");
  const none = agentForecastsHtml([], qs);
  assert.equal(/<li\b/.test(none), false, "no rows");
  assert.match(none, /no forecasts/i, "an empty Turn is said so");
});

test("the token panel shows the token once with a copy button, escaped", () => {
  const html = tokenPanelHtml({ name: "Bot", token: "abc-DEF_123", rotated: false, copied: false, copyFailed: false });
  assert.ok(html.includes("abc-DEF_123"));
  assert.ok(html.includes('data-pr="token-copy"') && html.includes("Copy token"));
  assert.ok(tokenPanelHtml({ name: "Bot", token: "t", rotated: true, copied: true, copyFailed: false }).includes("Copied"));
  assert.ok(tokenPanelHtml({ name: "Bot", token: "t", rotated: false, copied: false, copyFailed: true }).includes("Copying failed"));
  assert.equal(tokenPanelHtml({ name: X, token: X, rotated: false, copied: false, copyFailed: false }).includes("<img"), false);
});

test("every Worker error a screen can meet has words, and an unknown one still says its code", () => {
  const unknown = (code) => errorText(code).split(code).join("#");
  for (const code of ["name_taken", "name_reserved", "invalid_name", "account_deleted", "attestation_required", "agent_limit", "locked", "bad_forecast", "no_session", "network"]) {
    assert.notEqual(unknown(code), unknown("weird"), `${code} has a text of its own, not the unknown-code one`);
  }
  assert.match(errorText("weird"), /weird/, "an unknown code is shown so it can be reported");
});

test("a 404 reads as the call that got it: an Agent, a Forecast save, or a withdraw", () => {
  const agent = errorText("not_found", "agent");
  assert.match(agent, /Agent/);
  assert.notEqual(agent, errorText("not_found", "forecast"));
  assert.notEqual(agent, errorText("not_found", "withdraw"));
  assert.match(errorText("not_found", "forecast"), /open for saving/);
  assert.doesNotMatch(errorText("not_found", "forecast"), /Agent/);
  assert.match(errorText("not_found", "withdraw"), /no saved Forecast/);
  assert.match(errorText("not_found"), /not_found/, "with no call named, the code is shown");
  assert.equal(errorText("locked", "forecast"), errorText("locked"), "a code with one meaning has one text in every scope");
});

test("a lost session offers the way to sign in again, and no other error carries a link", () => {
  const href = `/auth/github?return=${encodeURIComponent("/#turn=review")}`;
  const html = errorHtml("no_session", "agent", href);
  const link = /<a [^>]*data-pr="signin"[^>]*href="([^"]*)"[^>]*>([^<]+)<\/a>/.exec(html);
  assert.ok(link, "the sign-in link is there");
  assert.equal(link[1], "/auth/github?return=%2F%23turn%3Dreview", "it comes back to the screen the visitor was on");
  assert.match(link[2], /[a-z]{3,}/i, "the link has a name");
  const said = html.replace(link[0], "");
  assert.match(said, /[a-z]{3,} [a-z]{2,}/i, "the lost session is told in words beside the link");
  assert.notEqual(said, errorHtml("internal", "agent", href), "and differently from an error with no sign-in");
  assert.equal(errorHtml("internal", "agent", href).includes("<a"), false);
  assert.equal(errorHtml("not_found", "forecast", href), esc(errorText("not_found", "forecast")));
  assert.equal(errorHtml("no_session", "agent", `"><img src=x>`).includes("<img"), false, "the link is escaped");
  assert.equal(errorHtml(X, "agent", href).includes("<img"), false, "so is a code the Worker made up");
});
