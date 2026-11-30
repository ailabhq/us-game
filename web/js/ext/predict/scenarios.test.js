import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { keysOf, memoryStorage } from "../../storage.js";
import { normalizeScenario } from "./data.js";
import { MAX_VALUE, SCENARIO_LABEL, createPlay, createResults, createScenarioDrafts, listHtml, recordText, resultsHtml, scoreScenario } from "./scenarios.js";
import { pointsNumber } from "./results.js";
import { pointForecast, settle } from "./scoring.js";

const ROOT = new URL("../../../data/game/scenarios/", import.meta.url);
const IDS = ["warmup-2019", "lockdown-claims-2020", "payroll-crash-2020", "gas-spike-2022"];
const load = (id) => normalizeScenario(JSON.parse(readFileSync(new URL(`${id}.json`, ROOT), "utf8")));
const X = "<img src=x onerror=window.__xss=1>";

test("a perfect forecast on every committed Question gives Points the sheet can print", () => {
  let widest = "";
  for (const id of IDS) {
    const s = load(id);
    const result = scoreScenario(s, (qid) => {
      const i = s.model.questions.findIndex((q) => q.id === qid);
      const p = s.answers[i].print;
      return { median: p, low: null, high: null };
    });
    for (const c of result.cards) {
      assert.ok(Math.abs(c.yours.score) < 1e-9, `${c.q.id} scores 0 on its own Print`);
      for (const text of [pointsNumber(c.yours.points), pointsNumber(c.spread.points)]) if (text.length > widest.length) widest = text;
    }
    for (const text of [pointsNumber(result.total), pointsNumber(result.spreadTotal)]) if (text.length > widest.length) widest = text;
  }
  assert.ok(widest.length <= 9, `the widest Points string is ${widest}`);
  assert.ok(widest.length >= 7, `the data does reach the thousands: ${widest}`);
});

test("copying Naive, skipping and not answering all earn zero, and Spread's Points come from its own range", () => {
  const s = load("warmup-2019");
  const none = scoreScenario(s, () => null);
  assert.equal(none.total, 0);
  for (const c of none.cards) {
    assert.equal(c.mine, null);
    assert.equal(c.yours.points, 0);
    const naive = pointForecast(c.q.naive.value);
    const expected = settle({ low: c.q.spread.low, median: c.q.spread.median, high: c.q.spread.high }, naive, c.answer.print, c.q.scale);
    assert.equal(c.spread.points, expected.points);
  }
  const copy = scoreScenario(s, (id) => ({ median: s.model.questions.find((q) => q.id === id).naive.value, low: null, high: null }));
  assert.equal(copy.total, 0);
});

test("a Draft with no range scores as a point forecast, and a range scores as a range", () => {
  const s = load("warmup-2019");
  const q = s.model.questions[0];
  const a = s.answers[0];
  const point = scoreScenario(s, (id) => (id === q.id ? { median: 4.2, low: null, high: null } : null)).cards[0];
  assert.deepEqual(point.mine, { low: 4.2, median: 4.2, high: 4.2 });
  assert.ok(Math.abs(point.yours.score - Math.abs(a.print - 4.2)) < 1e-12);
  const range = scoreScenario(s, (id) => (id === q.id ? { median: 4.3, low: 4.2, high: 4.4 } : null)).cards[0];
  assert.deepEqual(range.mine, { low: 4.2, median: 4.3, high: 4.4 });
  assert.ok(range.yours.points > 0, "a range that catches the Print beats Naive here");
});

test("a Scenario's Drafts are held in memory and start blank every time", () => {
  const s = load("warmup-2019");
  const first = createScenarioDrafts(s);
  assert.ok(first.set(s.model.questions[0].id, { median: 4.3, low: null, high: null }), "a Draft is taken although the Scenario's Lock is long past");
  assert.equal(first.get(s.model.questions[0].id).median, 4.3);
  const second = createScenarioDrafts(s);
  assert.deepEqual(second.ids(), [], "a new play shares nothing with the last");
  first.skip(s.model.questions[1].id);
  first.clear(s.model.questions[0].id);
  first.clear(s.model.questions[1].id);
  assert.deepEqual(first.ids(), []);
  assert.equal(first.isSkipped(s.model.questions[1].id), false);
});

test("the play hands the sheet the model and the way to settle, and not the Prints", () => {
  const s = load("gas-spike-2022");
  const play = createPlay(s);
  assert.deepEqual(Object.keys(play).sort(), ["brief", "id", "model", "settle", "title"]);
  assert.equal(JSON.stringify(play.model).includes("5.187"), false, "California's Print is not in the model");
  assert.equal(play.settle(() => null).cards.length, 4);
});

test("best and latest are kept under the Scenario's own keys and nothing else is touched", () => {
  const storage = memoryStorage();
  storage.setItem("predict:drafts:2026-W49", "{}");
  const results = createResults({ storage });
  assert.equal(results.get("warmup-2019"), null);
  assert.deepEqual(results.record("warmup-2019", 120.5), { best: 120.5, latest: 120.5 });
  assert.deepEqual(results.record("warmup-2019", 40), { best: 120.5, latest: 40 }, "a worse second play is the latest, not the best");
  assert.deepEqual(results.record("warmup-2019", 300), { best: 300, latest: 300 });
  assert.deepEqual(results.record("warmup-2019", -50), { best: 300, latest: -50 });
  assert.deepEqual(results.get("warmup-2019"), { best: 300, latest: -50 });
  assert.equal(results.get("gas-spike-2022"), null, "each Scenario has its own record");
  assert.deepEqual(keysOf(storage).sort(), ["predict:drafts:2026-W49", "predict:scenario:warmup-2019"]);
  assert.equal(storage.getItem("predict:drafts:2026-W49"), "{}");
});

test("a record that does not read back is no record, and a full disk loses only the saving", () => {
  const storage = memoryStorage();
  const results = createResults({ storage });
  for (const bad of ["{", "null", '{"v":2,"best":1,"latest":1}', '{"v":1,"best":"1","latest":1}', '{"v":1,"best":1}']) {
    storage.setItem("predict:scenario:warmup-2019", bad);
    assert.equal(results.get("warmup-2019"), null, bad);
  }
  const full = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
  assert.deepEqual(createResults({ storage: full }).record("warmup-2019", 5), { best: 5, latest: 5 });
});

test("the record reads best, latest and that it does not count", () => {
  assert.equal(recordText({ best: 120.4, latest: -3.2 }), "best +120 · latest \u22123 · practice, not counted");
  assert.equal(recordText(null), "not played yet · practice, not counted");
  assert.equal(recordText({ best: 1234.5, latest: 1234.5 }), "best +1,235 · latest +1,235 · practice, not counted");
  assert.equal(recordText({ best: -0.5, latest: -14.5 }), "best \u22121 · latest \u221215 · practice, not counted");
});

const INDEX = [
  { id: "warmup-2019", title: "Warm-up 2019", brief: "A quiet week.", questions: 4 },
  { id: X, title: X, brief: X, questions: X },
];

test("the list shows every Scenario with its record, and escapes what the index says", () => {
  const results = { get: (id) => (id === "warmup-2019" ? { best: 150, latest: 90 } : null) };
  const html = listHtml(INDEX, results, "warmup-2019");
  assert.match(html, /data-id="warmup-2019" aria-current="true"/);
  assert.match(html, /best \+150 · latest \+90 · practice, not counted/);
  assert.match(html, /not played yet · practice, not counted/);
  assert.equal(html.includes("<img"), false);
  assert.ok(html.includes("&lt;img src=x onerror=window.__xss=1&gt;"));
});

test("every result card shows at once, with Spread's Points beside yours and the note, and nothing of the League", () => {
  const s = load("lockdown-claims-2020");
  const result = scoreScenario(s, (id) => (id.startsWith("DOL-KS") ? { median: 20000, low: 15000, high: 25000 } : null));
  const html = resultsHtml({ title: s.title, result, record: { best: result.total, latest: result.total }, hasTurn: true });
  assert.equal((html.match(/data-pr="result"/g) ?? []).length, 4);
  assert.equal((html.match(/data-pr="spread-points"/g) ?? []).length, 4);
  assert.equal((html.match(/data-pr="happened"/g) ?? []).length, 4);
  assert.equal((html.match(/data-pr="points"/g) ?? []).length, 4);
  assert.match(html, /data-pr="print" data-value="23563">23,563</);
  assert.match(html, /Kansas.*23,563/);
  assert.match(html, /Thu 2 Apr 2020 08:30 ET/, "when the Print was first seen");
  assert.ok(html.includes(SCENARIO_LABEL), "the page says it is a Scenario that does not count");
  assert.match(html, /data-pr="replay"/);
  assert.match(html, /data-pr="turn-open"/);
  assert.doesNotMatch(resultsHtml({ title: s.title, result, record: null, hasTurn: false }), /turn-open/);
  assert.doesNotMatch(html, /Everyone's Forecasts|League|data-pr="pill"/i);
  const kansas = result.cards[0];
  assert.equal(html.includes(`data-points="${kansas.yours.points.toFixed(6)}"`), true, "the full-precision Points are on the card for a parity check");
});

test("a result card escapes the Question's own text and the note", () => {
  const s = load("warmup-2019");
  s.model.questions[0].title = X;
  s.answers[0].happened = X;
  const html = resultsHtml({ title: X, result: scoreScenario(s, () => null), record: null, hasTurn: false });
  assert.equal(html.includes("<img"), false);
  assert.ok(html.includes("&lt;img src=x onerror=window.__xss=1&gt;"));
});

test("a first play that scores below zero is recorded as the best, not clamped at zero", () => {
  const results = createResults({ storage: memoryStorage() });
  assert.deepEqual(results.record("warmup-2019", -250.5), { best: -250.5, latest: -250.5 });
  assert.deepEqual(results.get("warmup-2019"), { best: -250.5, latest: -250.5 });
  assert.deepEqual(results.record("warmup-2019", -300), { best: -250.5, latest: -300 }, "a worse negative play keeps the better one");
  assert.deepEqual(results.record("warmup-2019", -100), { best: -100, latest: -100 }, "and a better negative play beats it");
  assert.equal(recordText(results.get("warmup-2019")), "best \u2212100 · latest \u2212100 · practice, not counted");
});

test("a total of cards with both signs counts every card, and so does Spread's", () => {
  const s = load("warmup-2019");
  const drafts = new Map(s.model.questions.map((q, i) => [q.id, i % 2 === 0
    ? { median: s.answers[i].print, low: null, high: null }
    : { median: q.naive.value + 50 * q.scale, low: null, high: null }]));
  const result = scoreScenario(s, (id) => drafts.get(id));
  const points = result.cards.map((c) => c.yours.points);
  const positive = points.filter((p) => p > 0);
  const negative = points.filter((p) => p < 0);
  assert.equal(positive.length, 2, "two exact Forecasts beat Naive");
  assert.equal(negative.length, 2, "two far misses lose to Naive");
  assert.equal(result.total, points.reduce((a, b) => a + b, 0));
  assert.ok(Math.abs(result.total - (positive.reduce((a, b) => a + b, 0) + negative.reduce((a, b) => a + b, 0))) < 1e-9);
  assert.notEqual(result.total, positive.reduce((a, b) => a + b, 0), "the losses count");
  assert.notEqual(result.total, negative.reduce((a, b) => a + b, 0), "and so do the gains");
  const spread = result.cards.map((c) => c.spread.points);
  assert.ok(spread.some((p) => p > 0) && spread.some((p) => p < 0), "Spread has both signs here too");
  assert.equal(result.spreadTotal, spread.reduce((a, b) => a + b, 0));
});

test("a total that is not a finite number is never recorded, and the earlier record stays", () => {
  const storage = memoryStorage();
  const results = createResults({ storage });
  for (const bad of [-Infinity, Infinity, NaN, null, undefined, "12"]) assert.equal(results.record("warmup-2019", bad), null, `${bad} with no record`);
  assert.deepEqual(keysOf(storage), [], "nothing was written");
  results.record("warmup-2019", 80);
  const before = storage.getItem("predict:scenario:warmup-2019");
  for (const bad of [-Infinity, Infinity, NaN, null, undefined, "12"]) {
    assert.deepEqual(results.record("warmup-2019", bad), { best: 80, latest: 80 }, `${bad} leaves the record`);
    assert.equal(storage.getItem("predict:scenario:warmup-2019"), before);
  }
  assert.deepEqual(results.get("warmup-2019"), { best: 80, latest: 80 });
});

test("the largest figure a field takes still scores to Points a card can hold", () => {
  let widest = "";
  for (const id of IDS) {
    const s = load(id);
    for (const sign of [1, -1]) {
      const result = scoreScenario(s, () => ({ median: sign * MAX_VALUE, low: sign * MAX_VALUE, high: sign * MAX_VALUE }));
      assert.ok(Number.isFinite(result.total) && Number.isFinite(result.spreadTotal), `${id}: finite`);
      for (const c of result.cards) assert.ok(Number.isFinite(c.yours.points), `${c.q.id}: finite`);
      for (const text of [result.total, result.spreadTotal, ...result.cards.map((c) => c.yours.points)].map(pointsNumber)) {
        if (text.length > widest.length) widest = text;
      }
    }
  }
  assert.ok(widest.length <= 24, `the widest Points string is ${widest}`);
});

test("a Scenario's Points read as the Turn's do: whole, a half rounded away from zero, and a real minus", () => {
  const s = load("warmup-2019");
  const result = { ...scoreScenario(s, () => null), total: -14.5, spreadTotal: 14.5 };
  const record = { best: -0.5, latest: -14.5 };
  const html = resultsHtml({ title: s.title, result, record, hasTurn: false });
  assert.match(html, /data-pr="total-points"[^>]*>\u221215</);
  assert.match(html, /data-pr="total-spread"[^>]*>\+15</);
  assert.ok(html.includes(recordText(record)), "the card shows the record the one writer produces");
  assert.ok(!/>-\d/.test(html), "no hyphen stands in for a minus");
});
