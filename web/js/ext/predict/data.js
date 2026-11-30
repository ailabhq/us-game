// The Turn's static files. This module fetches data/game/** itself, starting from current.json, and never calls
// app.loadData: that caches a file for the whole session and takes only [a-z0-9_-]+ names. Every request revalidates
// (cache: "no-cache"), because the files change while the page is open.
//
// It reads current.json, the open Turn's packet and, for the strip's Warm-up link, scenarios/index.json. It never
// reads series.json (about 1.7 MB once every source has landed): a Question carries its own Series header.

import { createLoader } from "../../app/loader.js";

const ROOT = "data/game/";
const TURN_ID = /^\d{4}-W\d{2}$/;
const ET = "America/New_York";
export const WINDOW = 36;

const SERIES_LABELS = {
  "dollars per gallon": "Regular gasoline price",
  percent: "Unemployment rate",
  "initial claims": "Initial jobless claims",
  "housing units permitted": "Housing units permitted",
  "thousands of jobs": "Total nonfarm payrolls",
};

export const CLAIMS_NOTE =
  "Settles on DOL's ETA 539 figure, posted the day after the Thursday release; the Thursday advance figure doesn't count.";

/** A Scenario settles on the figure DOL's page 8 first showed, which is after the Release the Question names. */
export const SCENARIO_CLAIMS_NOTE =
  "Settles on DOL's ETA 539 figure as its page 8 first showed it, after the Thursday release; the Thursday advance figure doesn't count.";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const dateMs = (period) => Date.parse(`${period}T00:00:00Z`);
const isMonth = (period) => /^\d{4}-\d{2}$/.test(period);

/** Where a period falls on the time axis, in its own cadence: months since year 0, or weeks since 1970. */
export function periodIndex(period) {
  if (isMonth(period)) {
    const [y, m] = period.split("-").map(Number);
    return y * 12 + m - 1;
  }
  return dateMs(period) / (7 * 86400000);
}

/** The period `years` years before `period`: 12 months for a month, 52 weeks (364 days) for a weekly period. */
export function yearsBefore(period, years) {
  if (isMonth(period)) {
    const [y, m] = period.split("-").map(Number);
    return `${y - years}-${String(m).padStart(2, "0")}`;
  }
  return isoDate(dateMs(period) - years * 364 * 86400000);
}

/** "Oct 2025" for a month, "week ending 23 Nov 2025" for a week. */
export function shortPeriod(period) {
  if (isMonth(period)) {
    const [y, m] = period.split("-").map(Number);
    return `${MONTHS[m - 1].slice(0, 3)} ${y}`;
  }
  const d = new Date(dateMs(period));
  return `week ending ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCFullYear()}`;
}

/** An axis label: "Nov 2025" for a month, "23 Nov 2025" for a week. */
export function axisLabel(period) {
  if (isMonth(period)) return shortPeriod(period);
  const d = new Date(dateMs(period));
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCFullYear()}`;
}

/** The period as the Question states it: "November 2026" or "the week ending Mon 30 Nov 2026". */
export function periodLabel(period) {
  if (isMonth(period)) {
    const [y, m] = period.split("-").map(Number);
    return `${MONTHS[m - 1]} ${y}`;
  }
  const d = new Date(dateMs(period));
  return `the week ending ${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCFullYear()}`;
}

/** "Mon 30 Nov 00:00 ET" for an instant in ms, or "Mon 30 Nov 2026 00:00 ET" with `year`. */
export function etLabel(ms, { year = false } = {}) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: ET, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]),
  );
  return `${parts.weekday} ${parts.day} ${parts.month}${year ? ` ${parts.year}` : ""} ${parts.hour}:${parts.minute} ET`;
}

/** A value with the Series' decimals and thousands separators. */
export function formatValue(v, decimals) {
  return v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** "median 3.720 (3.581 to 3.854)" for a Draft or a saved Forecast. The range shows only when it is open. */
export function rangeText(f, decimals) {
  const fmt = (v) => formatValue(v, decimals);
  const open = f.low != null && f.high != null && (f.low !== f.median || f.high !== f.median);
  return `median ${fmt(f.median)}${open ? ` (${fmt(f.low ?? f.median)} to ${fmt(f.high ?? f.median)})` : ""}`;
}

/** "12 Dec 2026", the UTC date of an ISO instant, or null when it is not one. */
export function dateLabel(iso) {
  const ms = Date.parse(iso ?? "");
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCFullYear()}`;
}

const seriesLabel = (series) => SERIES_LABELS[series.unit] ?? series.unit;

/**
 * Notes a Question carries (#18 point 5, #14 point 6): claims settle on the ETA 539 figure, and a Naive whose seasonal
 * change comes from an earlier year says which year and which period of last year's stretch never printed.
 */
function notesFor(q, scenario) {
  const notes = [];
  if (q.series.source === "dol_claims") notes.push({ kind: "claims", text: scenario ? SCENARIO_CLAIMS_NOTE : CLAIMS_NOTE });
  if (q.naive.yearsBack > 1) {
    const printed = new Set(q.history.filter((h) => h.value !== null).map((h) => h.period));
    const missing = [yearsBefore(q.naive.period, 1), yearsBefore(q.period, 1)].filter((p) => !printed.has(p));
    const gap = missing.length ? `${missing.map(shortPeriod).join(" and ")} never printed` : "last year's stretch never fully printed";
    notes.push({ kind: "fallback", text: `Seasonal change from ${q.naive.seasonalYear}; ${gap}.` });
  }
  return notes;
}

const finite = (x, what) => {
  if (typeof x !== "number" || !Number.isFinite(x)) throw new Error(`packet: ${what} is not a number`);
  return x;
};

function question(raw, index, scenario, absent) {
  const s = raw.series;
  const series = {
    id: s.id, source: s.source, unit: s.unit, decimals: s.decimals, adjustment: s.adjustment, cadence: s.cadence,
    nonNegative: s.non_negative, sourceName: s.source_name,
  };
  if (!Number.isInteger(series.decimals) || series.decimals < 0) throw new Error(`packet: ${raw.id} has no decimals`);
  if (typeof series.nonNegative !== "boolean") {
    absent.add("non_negative");
    series.nonNegative = true; // the pipeline's default: a Series is floored at 0 unless its source says it can go below
  }
  if (typeof series.sourceName !== "string" || !series.sourceName) {
    absent.add("source_name");
    series.sourceName = raw.release.id;
  }
  // History is what printed before the asked period. Periods are ISO dates or months, which sort as text.
  const history = raw.history
    .filter((h) => String(h.period) < String(raw.period))
    .map((h) => ({ period: String(h.period), value: typeof h.value === "number" ? h.value : null }));
  const q = {
    id: String(raw.id),
    index,
    series,
    place: { kind: s.place.kind, id: String(s.place.id), name: s.place.name, state: s.place.state },
    period: String(raw.period),
    release: { id: raw.release.id, at: Date.parse(raw.release.at) },
    scale: finite(raw.scale, `${raw.id} scale`),
    naive: {
      value: finite(raw.naive.value, `${raw.id} naive`),
      period: String(raw.naive.period),
      seasonalYear: raw.naive.seasonal_year ?? null,
      yearsBack: raw.naive.years_back ?? null,
    },
    spread: {
      low: finite(raw.spread.low, `${raw.id} spread low`),
      median: finite(raw.spread.median, `${raw.id} spread median`),
      high: finite(raw.spread.high, `${raw.id} spread high`),
    },
    history,
    step: 10 ** -series.decimals,
  };
  q.label = seriesLabel(series);
  q.placeName = q.place.kind === "metro" ? `${q.place.name} metro` : q.place.name; // New York is both a metro and a state
  q.title = `${q.label} in ${q.placeName}`;
  q.notes = notesFor(q, scenario);
  return q;
}

/**
 * The packet as the sheet reads it. Each Question is rebuilt from the fields below and nothing else, so a field the
 * file should not carry, such as a Print, never reaches the chart. `scenario` is true for a Scenario packet, whose
 * claims note differs.
 */
export function normalizeTurn(packet, { scenario = false } = {}) {
  if (!TURN_ID.test(packet?.turn ?? "")) throw new Error("packet: no Turn id");
  const lockAt = Date.parse(packet.lock_at);
  if (!Number.isFinite(lockAt)) throw new Error("packet: lock_at is not a time");
  if (!Array.isArray(packet.questions) || !packet.questions.length) throw new Error("packet: no Questions");
  const absent = new Set();
  const questions = packet.questions.map((raw, i) => question(raw, i, scenario, absent));
  // A packet a pipeline run wrote before these fields existed can reach main after them, so a missing field is read as
  // its default and said once, never a sheet that does not open.
  for (const field of absent) console.warn(`predict: packet ${packet.id ?? packet.turn} has no series.${field} on some Questions; reading its default`);
  return { turn: packet.turn, lockAt, asOf: Date.parse(packet.as_of), questions };
}

const SCENARIO_ID = /^[a-z0-9][a-z0-9-]*$/;

/**
 * A Scenario packet as {id, title, brief, model, answers}. `model` is what the sheet reads, built by normalizeTurn, and
 * `answers[i]` is the Print and the "what happened" note of Question i, kept apart from it so the chart cannot see them.
 */
export function normalizeScenario(packet) {
  const model = normalizeTurn(packet, { scenario: true });
  const answers = packet.questions.map((raw) => ({
    print: finite(raw.print?.value, `${raw.id} print`),
    firstSeenAt: Date.parse(raw.print.first_seen_at),
    happened: String(raw.happened ?? ""),
  }));
  return { id: String(packet.id), title: String(packet.title), brief: String(packet.brief), model, answers };
}

export function createData({ fetchFn = (...a) => globalThis.fetch(...a), root = ROOT } = {}) {
  const loader = createLoader({ fetchFn });
  // A file that is not there, or that the host answers with its own page, reads as null. A request that failed throws.
  const getJson = (path) => loader.read(root + path, { optional: true, init: { cache: "no-cache" } });
  let scenarios = null;
  return {
    /** {open, previous} or null when no Turn has opened. */
    async current() {
      const c = await getJson("current.json");
      return TURN_ID.test(c?.open ?? "") ? c : null;
    },
    async turn(id) {
      const packet = await getJson(`turns/${id}/packet.json`);
      if (!packet) throw new Error(`${id} has no packet`);
      return normalizeTurn(packet);
    },
    /** The Scenario list [{id, title, brief, questions}], or null when there is no index. A failed request reads as none for now and is asked again next time. */
    scenarioIndex() {
      scenarios ??= getJson("scenarios/index.json").then(
        (index) => (Array.isArray(index?.scenarios) ? index.scenarios.filter((s) => SCENARIO_ID.test(s?.id ?? "")) : null),
        (err) => {
          scenarios = null;
          console.warn("predict: the Scenario list did not load", err);
          return null;
        },
      );
      return scenarios;
    },
    /** One Scenario, read from its packet. Nothing here goes to the Worker. */
    async scenario(id) {
      if (!SCENARIO_ID.test(id ?? "")) throw new Error(`${id} is not a Scenario`);
      const packet = await getJson(`scenarios/${id}.json`);
      if (!packet) throw new Error(`${id} has no packet`);
      const scenario = normalizeScenario(packet);
      if (scenario.id !== id) throw new Error(`${id}: the packet is for ${scenario.id}`);
      return scenario;
    },
  };
}
