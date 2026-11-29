// Scenarios (#17): a past Turn rebuilt as it stood at its Lock, played in the Turn sheet and settled in the browser on
// the first Prints in the packet. Nothing here reaches the Worker, the League or league.json. The best and latest Points
// of each Scenario live in this device's localStorage under their own keys.
import { esc } from "../../format.js";
import { createDrafts, effective, memoryStorage } from "./drafts.js";
import { etLabel, formatValue, periodLabel } from "./data.js";
import { forecast, pointForecast, settle } from "./scoring.js";

/** The label on every Scenario screen (#17 point 8). */
export const SCENARIO_LABEL = "Scenario: practice, not counted";

const KEY_PREFIX = "predict:scenario:";
const FOREVER = Number.MAX_SAFE_INTEGER;

/**
 * The largest figure a Scenario's Low, Median or High takes, in either direction. No Series in the packets reaches a
 * tenth of it, and a figure this size still scores to Points that fit on a card. Anything larger is a typo, and one
 * near the top of a double would score to infinity.
 */
export const MAX_VALUE = 1e9;

const isNum = (x) => typeof x === "number" && Number.isFinite(x);

/** Points as a Scenario shows them: whole Points, a plus sign above zero, and thousands separators. */
export function formatPoints(p) {
  const r = Math.round(p);
  return r === 0 ? "0" : `${r > 0 ? "+" : "-"}${Math.abs(r).toLocaleString("en-US")}`;
}

/** A Scenario's Drafts. They are never stored, so a reload starts blank. */
export function createScenarioDrafts(scenario) {
  return createDrafts({ storage: memoryStorage(), turn: scenario.id, lockAt: FOREVER });
}

/**
 * Score every Question of the Scenario. `draftOf(id)` is the visitor's Draft, or null for a Question they skipped or
 * left alone, which counts as a copy of Naive. Pure: nothing is stored. Returns {cards, total, spreadTotal}, where a
 * card is {q, answer, mine, yours, spread} and `mine` is the Forecast scored, or null for a copy of Naive.
 */
export function scoreScenario(scenario, draftOf) {
  const cards = scenario.model.questions.map((q, i) => {
    const answer = scenario.answers[i];
    const draft = draftOf(q.id);
    const e = draft ? effective(draft) : null;
    const mine = e ? forecast(e.low, e.median, e.high) : null;
    const naive = pointForecast(q.naive.value);
    return {
      q,
      answer,
      mine,
      yours: settle(mine ?? naive, naive, answer.print, q.scale),
      spread: settle(forecast(q.spread.low, q.spread.median, q.spread.high), naive, answer.print, q.scale),
    };
  });
  return {
    cards,
    total: cards.reduce((sum, c) => sum + c.yours.points, 0),
    spreadTotal: cards.reduce((sum, c) => sum + c.spread.points, 0),
  };
}

/** A Scenario in play: what the sheet reads, and the one way to settle it. The Prints stay inside `settle`. */
export function createPlay(scenario) {
  return {
    id: scenario.id,
    title: scenario.title,
    brief: scenario.brief,
    model: scenario.model,
    settle: (draftOf) => scoreScenario(scenario, draftOf),
  };
}

/** The best and latest Points of each Scenario, one localStorage key each. A key that does not read back is no record. */
export function createResults({ storage }) {
  const read = (id) => {
    try {
      const blob = JSON.parse(storage.getItem(KEY_PREFIX + id) ?? "null");
      return blob?.v === 1 && isNum(blob.best) && isNum(blob.latest) ? { best: blob.best, latest: blob.latest } : null;
    } catch {
      return null;
    }
  };
  return {
    get: read,
    /**
     * Keep `total` as the latest result, and as the best if it beats the old one. A total that is not a finite number
     * is not a result: nothing is written, and the record stays as it was (null when there is none).
     */
    record(id, total) {
      const old = read(id);
      if (!isNum(total)) return old;
      const next = { best: old ? Math.max(old.best, total) : total, latest: total };
      try {
        storage.setItem(KEY_PREFIX + id, JSON.stringify({ v: 1, ...next }));
      } catch {
        /* private mode or a full disk: the result shows this once and is not kept */
      }
      return next;
    },
  };
}

/** "best +12 · latest +3 · practice, not counted", or "not played yet · practice, not counted". */
export const recordText = (rec) =>
  `${rec ? `best ${formatPoints(rec.best)} · latest ${formatPoints(rec.latest)}` : "not played yet"} · practice, not counted`;

/** The Scenario list: one button per Scenario with its brief and record. `activeId` marks the one being played. */
export function listHtml(index, results, activeId) {
  const items = index.map((s) => {
    const n = Number(s.questions);
    return `<li><button type="button" class="pr-sitem" data-pr="scenario-open" data-id="${esc(s.id)}"${s.id === activeId ? ' aria-current="true"' : ""}>
        <span class="pr-stitle"><b>${esc(s.title)}</b>${Number.isInteger(n) ? ` <span>${n} Questions</span>` : ""}</span>
        <span class="pr-brief">${esc(s.brief)}</span>
        <small data-pr="scenario-record">${esc(recordText(results.get(s.id)))}</small>
      </button></li>`;
  });
  return `<ul class="pr-slist">${items.join("")}</ul>`;
}

const score3 = (v) => v.toLocaleString("en-US", { maximumSignificantDigits: 3 });

/** What the visitor's Forecast was and how it fared, in words. */
function yoursText(c) {
  const { q, mine, answer } = c;
  const d = q.series.decimals;
  if (!mine) return "Not answered, counts as Naive";
  if (mine.low === mine.high) return `Forecast ${formatValue(mine.median, d)}`;
  const caught = answer.print >= mine.low && answer.print <= mine.high;
  return `Range ${formatValue(mine.low, d)} to ${formatValue(mine.high, d)}, median ${formatValue(mine.median, d)}, ${caught ? "caught" : "missed"} the Print`;
}

/** One result card. Every value goes through esc, the packet's own text included. */
export function cardHtml(c, i) {
  const { q, answer } = c;
  const d = q.series.decimals;
  const seen = Number.isFinite(answer.firstSeenAt) ? ` · first seen ${etLabel(answer.firstSeenAt, { year: true })}` : "";
  return `<li class="pr-card" data-pr="result" data-i="${i}" data-points="${c.yours.points.toFixed(6)}" data-spread-points="${c.spread.points.toFixed(6)}">
      <h3 class="pr-card-q"><span class="n">${i + 1}</span>${esc(q.title)}, ${esc(periodLabel(q.period))}</h3>
      <p class="pr-printline">Print <b data-pr="print" data-value="${esc(answer.print)}">${esc(formatValue(answer.print, d))}</b> <small>${esc(q.series.unit)}${esc(seen)}</small></p>
      <p class="pr-yours" data-pr="yours">${esc(yoursText(c))}</p>
      <div class="pr-pts">
        <span class="pr-pt">You <b data-pr="points">${esc(formatPoints(c.yours.points))}</b></span>
        <span class="pr-pt pr-pt-spread">Spread <b data-pr="spread-points">${esc(formatPoints(c.spread.points))}</b></span>
      </div>
      <p class="pr-score">Score ${esc(score3(c.yours.score))} · Naive ${esc(score3(c.yours.scoreNaive))} · Spread ${esc(score3(c.spread.score))}</p>
      <p class="pr-happened" data-pr="happened">${esc(answer.happened)}</p>
    </li>`;
}

/**
 * The results screen's body: the totals, every card at once, and the way out. The cards are the Turn's result cards
 * and nothing else: no "Everyone's Forecasts", no League and no tile pill, because the Prints are public history.
 */
export function resultsHtml({ title, result, record, hasTurn, share = false }) {
  return `<section class="pr-results" data-pr="results">
      <h2 class="pr-q" tabindex="-1">${esc(title)}: results</h2>
      <p class="pr-sub" data-pr="scenario-label">${esc(SCENARIO_LABEL)}</p>
      <p class="pr-total">You <b data-pr="total-points" data-points="${result.total.toFixed(6)}">${esc(formatPoints(result.total))}</b>
        <span class="pr-pt-spread">Spread <b data-pr="total-spread">${esc(formatPoints(result.spreadTotal))}</b></span>
        <small data-pr="total-record">${esc(recordText(record))}</small></p>
      <ol class="pr-cards">${result.cards.map(cardHtml).join("")}</ol>
      <nav class="pr-nav">
        <button type="button" class="pr-btn pr-primary" data-pr="replay">Replay</button>
        ${share ? `<button type="button" class="pr-btn" data-pr="share-scenario" aria-haspopup="dialog">Share</button>` : ""}
        ${hasTurn ? `<button type="button" class="pr-btn" data-pr="turn-open">This week's Turn</button>` : ""}
      </nav>
    </section>`;
}

/** The Scenario list and results, on top of the packet loader. `data` is createData(). */
export function createScenarios({ data, storage }) {
  return {
    index: () => data.scenarioIndex(),
    results: createResults({ storage }),
    async load(id) {
      return createPlay(await data.scenario(id));
    },
  };
}
