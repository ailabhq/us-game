import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CLAIMS_NOTE, SCENARIO_CLAIMS_NOTE, createData, etLabel, formatValue, normalizeScenario, normalizeTurn, periodLabel, shortPeriod, yearsBefore } from "./data.js";
import { yDomain } from "./chart.js";

const monthly = (extra = {}) => {
  const history = [];
  for (let y = 2023; y <= 2026; y++) {
    for (let m = 1; m <= 12; m++) {
      const period = `${y}-${String(m).padStart(2, "0")}`;
      if (period >= "2026-10") break;
      history.push(period === "2025-10" ? { period, void: "X" } : { period, value: 3 + (m % 4) / 10 });
    }
  }
  return {
    id: "FX-NSA-M/2026-10", period: "2026-10", scale: 0.1, history,
    series: { id: "FX-NSA-M", source: "bls_laus", source_name: "BLS local unemployment", label: "Unemployment rate", non_negative: true, place: { kind: "metro", id: "18140", name: "Columbus", state: "OH" }, unit: "percent", decimals: 1, adjustment: "NSA", cadence: "monthly" },
    release: { id: "bls-2026-11-20", at: "2026-11-20T13:30:00.000Z" },
    naive: { value: 3.4, period: "2026-09", seasonal_year: 2024, years_back: 2 },
    spread: { low: 3.2, median: 3.4, high: 3.6 },
    ...extra,
  };
};
const turn = (...questions) => ({ turn: "2026-W49", lock_at: "2026-11-30T05:00:00.000Z", as_of: "2026-11-27T21:00:00.000Z", questions });

test("a claims Question carries the ETA 539 note, and others do not", () => {
  const claims = normalizeTurn(turn(monthly({ series: { ...monthly().series, source: "dol_claims", source_name: "DOL weekly claims", label: "Initial jobless claims", unit: "initial claims", decimals: 0, cadence: "weekly", week_ends: "Saturday" } }))).questions[0];
  assert.ok(claims.notes.some((n) => n.kind === "claims" && n.text === CLAIMS_NOTE));
  assert.equal(normalizeTurn(turn(monthly({ naive: { value: 3.4, period: "2026-09", seasonal_year: 2025, years_back: 1 } }))).questions[0].notes.length, 0);
});

test("a fallback Naive says which year its seasonal change comes from and what never printed", () => {
  const q = normalizeTurn(turn(monthly())).questions[0];
  const note = q.notes.find((n) => n.kind === "fallback");
  assert.match(note.text, /2024/, "the year the change comes from");
  assert.match(note.text, /Oct 2025/, "the period that never printed");
});

test("a fallback note still reads when the history does not show the gap", () => {
  const full = monthly();
  full.history = full.history.map((h) => (h.period === "2025-10" ? { period: h.period, value: 3.3 } : h));
  const note = normalizeTurn(turn(full)).questions[0].notes.find((n) => n.kind === "fallback");
  assert.match(note.text, /2024/, "the year the change comes from");
  assert.doesNotMatch(note.text, /undefined|NaN|Oct/, "no period is named when the history shows none missing");
});

test("a weekly fallback names the week ending that never printed", () => {
  const weekly = {
    id: "DOL-KS/2026-11-21", period: "2026-11-21", scale: 1000,
    history: [{ period: "2025-11-15", value: 4100 }, { period: "2025-11-22", void: "x" }, { period: "2026-11-14", value: 4000 }],
    series: { id: "DOL-KS", source: "dol_claims", source_name: "DOL weekly claims", label: "Initial jobless claims", non_negative: true, place: { kind: "state", id: "20", name: "Kansas", state: "KS" }, unit: "initial claims", decimals: 0, adjustment: "NSA", cadence: "weekly", week_ends: "Saturday" },
    release: { id: "dol-1", at: "2026-11-27T13:30:00.000Z" },
    naive: { value: 4000, period: "2026-11-14", seasonal_year: 2024, years_back: 2 },
    spread: { low: 3000, median: 4000, high: 5000 },
  };
  const note = normalizeTurn(turn(weekly)).questions[0].notes.find((n) => n.kind === "fallback");
  assert.match(note.text, /2024/, "the year the change comes from");
  assert.match(note.text, /22 Nov 2025/, "the week that never printed");
});

test("history stops before the asked period, so a Print there cannot reach the chart", () => {
  const raw = monthly();
  raw.history.push({ period: "2026-10", value: 99.9 }, { period: "2026-11", value: 99.9 });
  const q = normalizeTurn(turn(raw)).questions[0];
  assert.equal(q.history.at(-1).period, "2026-09");
  assert.ok(yDomain(q).hi < 10);
});

test("the Question is built from known fields only", () => {
  const q = normalizeTurn(turn(monthly({ print: { value: 5 }, actual: 5, result: { points: 12 } }))).questions[0];
  assert.deepEqual(Object.keys(q).sort(), ["history", "id", "index", "label", "naive", "notes", "period", "place", "placeName", "release", "scale", "series", "spread", "step", "title"]);
});

test("a packet that is not a Turn is refused", () => {
  assert.throws(() => normalizeTurn({ turn: "W49", lock_at: "2026-11-30T05:00:00.000Z", questions: [monthly()] }), /Turn id/);
  assert.throws(() => normalizeTurn({ ...turn(monthly()), lock_at: "soon" }), /lock_at/);
  assert.throws(() => normalizeTurn(turn()), /no Questions/);
  assert.throws(() => normalizeTurn(turn(monthly({ naive: { value: "3.4", period: "2026-09" } }))), /naive/);
});

test("labels and times read in ET", () => {
  assert.equal(etLabel(Date.parse("2026-11-30T05:00:00.000Z")), "Mon 30 Nov 00:00 ET");
  assert.equal(etLabel(Date.parse("2026-12-01T15:00:00.000Z")), "Tue 1 Dec 10:00 ET");
  assert.equal(etLabel(Date.parse("2026-07-06T04:00:00.000Z")), "Mon 6 Jul 00:00 ET", "daylight time");
  assert.equal(periodLabel("2026-11"), "November 2026");
  assert.equal(periodLabel("2026-11-30"), "the week ending Mon 30 Nov 2026");
  assert.equal(shortPeriod("2025-10"), "Oct 2025");
  assert.equal(yearsBefore("2026-11", 1), "2025-11");
  assert.equal(yearsBefore("2026-11-30", 1), "2025-12-01", "a year back is 52 weeks");
});

test("the Turn files are fetched with revalidation, and a missing file is not an error", async () => {
  const calls = [];
  const files = { "data/game/current.json": { open: "2026-W49", previous: "2026-W48" }, "data/game/turns/2026-W49/packet.json": turn(monthly()) };
  const fetchFn = async (url, init) => {
    calls.push([url, init.cache]);
    const body = files[url];
    return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => { throw new Error("no body"); } };
  };
  const data = createData({ fetchFn });
  assert.deepEqual(await data.current(), { open: "2026-W49", previous: "2026-W48" });
  assert.equal((await data.turn("2026-W49")).questions.length, 1);
  assert.equal(await data.scenarioIndex(), null);
  assert.equal(await data.scenarioIndex(), null);
  assert.deepEqual(calls.map(([u]) => u), ["data/game/current.json", "data/game/turns/2026-W49/packet.json", "data/game/scenarios/index.json"], "the index is asked once");
  assert.ok(calls.every(([, cache]) => cache === "no-cache"));
  assert.ok(!calls.some(([u]) => u.includes("series.json")), "series.json is never read");
  await assert.rejects(data.turn("2026-W50"), /no packet/);
  const page = { ok: true, status: 200, json: async () => JSON.parse("<!doctype html>") };
  assert.equal(await createData({ fetchFn: async () => page }).current(), null, "a host's own page for a missing file reads as missing");
  const down = createData({ fetchFn: async () => ({ ok: false, status: 503, json: async () => null }) });
  await assert.rejects(down.current(), /http_503/, "a server that failed is not a missing file");
});

test("a Scenario list that failed to load is asked for again, and one that loaded is kept", async () => {
  mock.method(console, "warn", () => {});
  const answers = [{ ok: false, status: 503, json: async () => null }, { ok: true, status: 200, json: async () => ({ scenarios: [{ id: "warmup-2019", title: "Warm-up", brief: "b", questions: 4 }] }) }];
  let calls = 0;
  const data = createData({ fetchFn: async () => answers[calls++] });
  assert.equal(await data.scenarioIndex(), null, "an outage reads as no list for now");
  assert.deepEqual((await data.scenarioIndex()).map((s) => s.id), ["warmup-2019"], "and the next ask goes to the server again");
  await data.scenarioIndex();
  assert.equal(calls, 2, "a list that loaded is not asked for again");
  mock.restoreAll();
});

const ROOT = new URL("../../../data/game/scenarios/", import.meta.url);
const packetFile = (name) => JSON.parse(readFileSync(new URL(name, ROOT), "utf8"));
const IDS = ["warmup-2019", "lockdown-claims-2020", "payroll-crash-2020", "gas-spike-2022"];

test("a CES Question reads as total nonfarm payrolls in thousands of jobs", () => {
  const q = normalizeScenario(packetFile("payroll-crash-2020.json")).model.questions[0];
  assert.equal(q.label, "Total nonfarm payrolls");
  assert.equal(q.title, "Total nonfarm payrolls in Michigan");
  assert.equal(q.series.unit, "thousands of jobs");
});

test("a Scenario's claims Question carries its own note, not the live one", () => {
  const lockdown = normalizeScenario(packetFile("lockdown-claims-2020.json")).model.questions;
  for (const q of lockdown) {
    assert.deepEqual(q.notes.filter((n) => n.kind === "claims").map((n) => n.text), [SCENARIO_CLAIMS_NOTE]);
  }
  assert.notEqual(SCENARIO_CLAIMS_NOTE, CLAIMS_NOTE);
  assert.doesNotMatch(SCENARIO_CLAIMS_NOTE, /day after/, "the Scenario's Print is first seen a week on, not the day after");
  const live = normalizeTurn(packetFile("lockdown-claims-2020.json")).questions[0];
  assert.equal(live.notes.find((n) => n.kind === "claims").text, CLAIMS_NOTE, "a live Turn keeps its note");
});

test("a Scenario's Print and note stay out of the Question the chart reads", () => {
  for (const id of IDS) {
    const s = normalizeScenario(packetFile(`${id}.json`));
    assert.equal(s.id, id);
    assert.equal(s.answers.length, s.model.questions.length);
    for (const q of s.model.questions) {
      assert.deepEqual(Object.keys(q).filter((k) => /print|happened|actual/i.test(k)), [], `${q.id}: no Print or note on the Question`);
      assert.ok(q.history.every((h) => h.period < q.period), `${q.id}: history stops before the asked period`);
      assert.ok(q.history.length >= 36, `${q.id}: 36 points of history`);
    }
  }
});

test("each Scenario's note names the Print figure the Question settles on", () => {
  for (const id of IDS) {
    const s = normalizeScenario(packetFile(`${id}.json`));
    for (const [i, q] of s.model.questions.entries()) {
      const raw = packetFile(`${id}.json`).questions[i];
      assert.ok(s.answers[i].happened.includes(formatValue(raw.print.value, q.series.decimals)), `${q.id}: "${s.answers[i].happened}" names ${raw.print.value}`);
      assert.equal(raw.id, q.id);
    }
  }
});

test("the loader reads the index and one packet, and refuses an id that is not a Scenario", async () => {
  const files = { "data/game/scenarios/index.json": { scenarios: [{ id: "warmup-2019", title: "Warm-up 2019", brief: "b", questions: 4 }, { id: "../x", title: "bad" }] } };
  for (const id of IDS) files[`data/game/scenarios/${id}.json`] = packetFile(`${id}.json`);
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push(url);
    assert.equal(init.cache, "no-cache");
    const body = files[url];
    return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => null };
  };
  const data = createData({ fetchFn });
  assert.deepEqual((await data.scenarioIndex()).map((s) => s.id), ["warmup-2019"], "an entry whose id is not a slug is dropped");
  assert.equal((await data.scenario("warmup-2019")).model.questions.length, 4);
  await assert.rejects(data.scenario("../current"), /not a Scenario/);
  await assert.rejects(data.scenario("nope-2000"), /no packet/);
  assert.equal(calls.some((u) => u.includes("..")), false);
  files["data/game/scenarios/warmup-2019.json"] = packetFile("gas-spike-2022.json");
  await assert.rejects(data.scenario("warmup-2019"), /packet is for gas-spike-2022/);
});

test("etLabel can carry the year", () => {
  assert.equal(etLabel(Date.parse("2020-03-23T04:00:00.000Z"), { year: true }), "Mon 23 Mar 2020 00:00 ET");
});

test("a Scenario whose Print is not a finite number is refused by the loader, so it is never scored", () => {
  const bad = [null, undefined, "4.3", Infinity, -Infinity, NaN, {}, [4.3]];
  for (const value of bad) {
    const p = packetFile("warmup-2019.json");
    p.questions[1].print.value = value;
    assert.throws(() => normalizeScenario(p), /print is not a number/, String(value));
  }
  const noPrint = packetFile("warmup-2019.json");
  delete noPrint.questions[0].print;
  assert.throws(() => normalizeScenario(noPrint), /print is not a number/, "a Question with no Print object");
  assert.doesNotThrow(() => normalizeScenario(packetFile("warmup-2019.json")), "the committed packet loads");
});
