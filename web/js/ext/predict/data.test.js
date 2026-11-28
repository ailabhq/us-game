import { test } from "node:test";
import assert from "node:assert/strict";
import { CLAIMS_NOTE, createData, etLabel, normalizeTurn, periodLabel, shortPeriod, yearsBefore } from "./data.js";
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
    series: { id: "FX-NSA-M", source: "bls_laus", place: { kind: "metro", id: "18140", name: "Columbus", state: "OH" }, unit: "percent", decimals: 1, adjustment: "NSA", cadence: "monthly" },
    release: { id: "bls-2026-11-20", at: "2026-11-20T13:30:00.000Z" },
    naive: { value: 3.4, period: "2026-09", seasonal_year: 2024, years_back: 2 },
    spread: { low: 3.2, median: 3.4, high: 3.6 },
    ...extra,
  };
};
const turn = (...questions) => ({ turn: "2026-W49", lock_at: "2026-11-30T05:00:00.000Z", as_of: "2026-11-27T21:00:00.000Z", questions });

test("a claims Question carries the ETA 539 note, and others do not", () => {
  const claims = normalizeTurn(turn(monthly({ series: { ...monthly().series, source: "dol_claims", unit: "initial claims", decimals: 0, cadence: "weekly", week_ends: "Saturday" } }))).questions[0];
  assert.ok(claims.notes.some((n) => n.kind === "claims" && n.text === CLAIMS_NOTE));
  assert.match(CLAIMS_NOTE, /ETA 539 figure.*Thursday advance figure doesn't count/);
  assert.equal(normalizeTurn(turn(monthly({ naive: { value: 3.4, period: "2026-09", seasonal_year: 2025, years_back: 1 } }))).questions[0].notes.length, 0);
});

test("a fallback Naive says which year its seasonal change comes from and what never printed", () => {
  const q = normalizeTurn(turn(monthly())).questions[0];
  const note = q.notes.find((n) => n.kind === "fallback");
  assert.equal(note.text, "Seasonal change from 2024; Oct 2025 never printed.");
});

test("a fallback note still reads when the history does not show the gap", () => {
  const full = monthly();
  full.history = full.history.map((h) => (h.period === "2025-10" ? { period: h.period, value: 3.3 } : h));
  const note = normalizeTurn(turn(full)).questions[0].notes.find((n) => n.kind === "fallback");
  assert.equal(note.text, "Seasonal change from 2024; last year's stretch never fully printed.");
});

test("a weekly fallback names the week ending that never printed", () => {
  const weekly = {
    id: "DOL-KS/2026-11-21", period: "2026-11-21", scale: 1000,
    history: [{ period: "2025-11-15", value: 4100 }, { period: "2025-11-22", void: "x" }, { period: "2026-11-14", value: 4000 }],
    series: { id: "DOL-KS", source: "dol_claims", place: { kind: "state", id: "20", name: "Kansas", state: "KS" }, unit: "initial claims", decimals: 0, adjustment: "NSA", cadence: "weekly", week_ends: "Saturday" },
    release: { id: "dol-1", at: "2026-11-27T13:30:00.000Z" },
    naive: { value: 4000, period: "2026-11-14", seasonal_year: 2024, years_back: 2 },
    spread: { low: 3000, median: 4000, high: 5000 },
  };
  const note = normalizeTurn(turn(weekly)).questions[0].notes.find((n) => n.kind === "fallback");
  assert.equal(note.text, "Seasonal change from 2024; week ending 22 Nov 2025 never printed.");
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
  assert.equal(await data.hasScenarios(), false);
  assert.equal(await data.hasScenarios(), false);
  assert.deepEqual(calls.map(([u]) => u), ["data/game/current.json", "data/game/turns/2026-W49/packet.json", "data/game/scenarios/index.json"], "the index is asked once");
  assert.ok(calls.every(([, cache]) => cache === "no-cache"));
  assert.ok(!calls.some(([u]) => u.includes("series.json")), "series.json is never read");
  await assert.rejects(data.turn("2026-W50"), /no packet/);
  assert.equal(await createData({ fetchFn: async () => ({ ok: true, status: 200, json: async () => { throw new Error("html"); } }) }).current(), null);
});
