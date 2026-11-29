// Release week: a locked Turn read from the pipeline's public files. `createWeekData` fetches them and `buildWeek` joins
// them into one model that the timeline, the League, the chip, the map pills and the Game lenses all read, so no screen
// works out a Point or a Print for itself.
//
// Files of Turn T, all under data/game/: turns/T/packet.json, turns/T/dump-<lock>.json (everyone's Forecasts, public
// since the Lock), turns/T/scores.json (Prints, Naive, Spread and every Player's Points), turns/T/changes.json, and
// league.json (names, kinds, Titles). The Print is shown only once the clock has passed its Release, so a page whose
// clock is early never reads one that the files already hold.
import { createLoader } from "../../app/loader.js";
import { normalizeTurn } from "./data.js";
import { verdict } from "./results.js";

const ROOT = "data/game/";
const DAY = 86_400_000;

const SOURCE_NAMES = {
  eia: "EIA gasoline prices",
  dol_claims: "DOL weekly claims",
  bls_laus: "BLS local unemployment",
  bls_ces: "BLS payrolls",
  census_permits: "Census building permits",
};

/** "20261207T0500Z" for the instant a Turn locks: the name of its dump file. */
export const lockName = (lockAt) => `${new Date(lockAt).toISOString().replace(/[-:]/g, "").slice(0, 13)}Z`;

/** The Turn after `turnId`: the ISO week a Lock later, "2026-W52" -> "2027-W01" across the year end. */
export function nextTurnId(turnId) {
  const [y, w] = turnId.split("-W").map(Number);
  const jan4 = Date.UTC(y, 0, 4);
  const week1 = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY;
  const thursday = new Date(week1 + (w - 1) * 7 * DAY + 7 * DAY + 3 * DAY);
  const year = thursday.getUTCFullYear();
  const day = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / DAY);
  return `${year}-W${String(Math.floor(day / 7) + 1).padStart(2, "0")}`;
}

export function createWeekData({ fetchFn = (...a) => globalThis.fetch(...a), root = ROOT } = {}) {
  const loader = createLoader({ fetchFn });
  const locked = new Map(); // turn -> {packet, dump}: the two files that never change once the Lock has passed are read once
  const seen = new Map(); // path -> {text, value} for the files a poll rereads: one that has not changed answers with the object it answered before
  // A file that is not there, or that the host answers with its own page, reads as null. A request that failed throws.
  async function getJson(path, track = false) {
    const value = await loader.read(root + path, { optional: true, init: { cache: "no-cache" } });
    if (!track || value === null) return value;
    const text = JSON.stringify(value);
    const before = seen.get(path);
    if (before?.text === text) return before.value;
    seen.set(path, { text, value });
    return value;
  }
  const live = (turn) => Promise.all([
    getJson(`turns/${turn}/scores.json`, true), getJson("league.json", true), getJson(`turns/${turn}/changes.json`, true),
  ]).then(([scores, league, changes]) => ({ scores, league, changes }));

  return {
    /**
     * The files of a locked Turn: {packet, dump, scores, league, changes}, or null when it has no packet, no dump or no
     * scores yet. The dump and the packet never change once the Lock has passed, so they are read once and `refresh`
     * leaves them alone. A Turn whose files have not appeared costs one request a call: the packet while it has none,
     * then the dump while it has none, then scores.json while it has none.
     */
    async load(turn) {
      let held = locked.get(turn);
      if (!held) {
        const packet = await getJson(`turns/${turn}/packet.json`);
        if (!packet) return null;
        held = { packet, dump: null };
        locked.set(turn, held);
      }
      if (!held.dump) {
        held.dump = await getJson(`turns/${turn}/dump-${lockName(Date.parse(held.packet.lock_at))}.json`);
        if (!held.dump) return null;
      }
      const scores = await getJson(`turns/${turn}/scores.json`, true);
      if (!scores) return null;
      const [league, changes] = await Promise.all([getJson("league.json", true), getJson(`turns/${turn}/changes.json`, true)]);
      return { packet: held.packet, dump: held.dump, scores, league, changes };
    },
    /** The parts that change while Prints land: scores, the League and the Turn's changes. */
    async refresh(files) {
      const fresh = await live(files.packet.turn);
      return fresh.scores ? { ...files, ...fresh } : files;
    },
    /** One Player's record: calibration and a line per Question. null when the Player has none. */
    record: (playerId) => getJson(`records/${encodeURIComponent(playerId)}.json`),
    /** A Turn's packet alone, for the places of the Questions in a record. */
    packet: (turn) => getJson(`turns/${turn}/packet.json`),
  };
}

const rankRows = (league) => new Map((Array.isArray(league?.players) ? league.players : []).map((p) => [p.id, p]));

/** league.json as the views read it: a file that is missing, or lacks a part, reads as an empty League, never a throw. */
const leagueOf = (league) => ({
  through: null,
  ...(league && typeof league === "object" ? league : {}),
  players: Array.isArray(league?.players) ? league.players : [],
  baselines: Array.isArray(league?.baselines) ? league.baselines : [],
  governors: league?.governors && typeof league.governors === "object" ? league.governors : {},
});

/** What a Player's name, kind and badges are, from their League row, or a stand-in for one the League does not list yet. */
function whoIs(id, byId) {
  const row = byId.get(id);
  return row
    ? { id, name: row.name, kind: row.kind, owner: row.owner, title: row.title, excluded: !!row.excluded, retired: !!row.retired }
    : { id, name: `Player ${String(id).slice(0, 4)}`, kind: "human", owner: null, title: null, excluded: false, retired: false };
}

/** The baselines' rows in "Everyone's Forecasts": Naive is a point, Spread a band, and each carries its Points. */
function baselineRows(sq) {
  return [
    { id: "naive", name: "Naive", kind: "baseline", low: sq.naive.value, median: sq.naive.value, high: sq.naive.value, points: sq.naive.points, score: sq.naive.score },
    { id: "spread", name: "Spread", kind: "baseline", low: sq.spread.low, median: sq.spread.median, high: sq.spread.high, points: sq.spread.points, score: sq.spread.score },
  ];
}

/**
 * The Release week of one locked Turn. `files` is what createWeekData.load answered, `meId` is the Player the week is for
 * (the signed-in Player, or the Player a shared link names) or null, `now` is the clock in ms and `stateName(code)`
 * names a state for the Governor lines. `self` says that Player is the one looking: a week built for someone else
 * (a /r/ link) calls them by name where it would say "you".
 *
 * Every Question is {q, status, print, reason, errata, naive, spread, mine, rows}. `status` is "landed" only once the
 * Print is settled and the clock has passed its Release. `mine` is null for a visitor with no Forecast in this Turn (a
 * spectator), and otherwise {forecast} or {skipped}, with the Forecast's Points and Score once it landed.
 */
export function buildWeek({ files, meId = null, now, stateName = (s) => s, self = true }) {
  const model = normalizeTurn(files.packet);
  const byId = rankRows(files.league);
  const settled = new Map(files.scores.questions.map((s) => [s.id, s]));
  const mineRows = meId ? files.dump.forecasts.filter((f) => f.player === meId) : [];
  const mineBy = new Map(mineRows.map((f) => [f.question, f]));
  const mineScores = meId ? files.scores.players?.[meId]?.forecasts ?? {} : {};
  const spectator = mineRows.length === 0;

  const forecastsBy = new Map();
  for (const f of files.dump.forecasts) {
    if (!forecastsBy.has(f.question)) forecastsBy.set(f.question, []);
    forecastsBy.get(f.question).push(f);
  }

  const questions = [];
  for (const q of model.questions) {
    const sq = settled.get(q.id);
    if (!sq) continue; // a Question that moved to a later Turn settles there
    const status = sq.status === "void" ? "void" : sq.status === "settled" && now >= q.release.at ? "landed" : "pending";
    const landed = status === "landed";
    const baselines = baselineRows(sq).map((b) => (landed ? b : { ...b, points: null, score: null }));
    const rows = (forecastsBy.get(q.id) ?? []).map((f) => {
      const s = landed ? files.scores.players?.[f.player]?.forecasts?.[q.id] : null;
      return {
        ...whoIs(f.player, byId), low: f.low, median: f.median, high: f.high, model: f.model ?? null, rationale: f.rationale ?? null,
        points: s?.points ?? null, score: s?.score ?? null, me: f.player === meId,
      };
    });
    rows.sort((a, b) => (b.points ?? -Infinity) - (a.points ?? -Infinity) || a.name.localeCompare(b.name));
    const f = mineBy.get(q.id);
    let mine = null;
    if (!spectator) {
      if (!f) mine = { skipped: true };
      else {
        const s = landed ? mineScores[q.id] : null;
        mine = { forecast: { low: f.low, median: f.median, high: f.high, points: s?.points ?? null, score: s?.score ?? null } };
      }
    }
    questions.push({
      q, status, print: landed ? sq.print : null, reason: sq.void ?? null, errata: sq.errata ?? null,
      naive: sq.naive, spread: sq.spread, mine, baselines, rows,
    });
  }

  const releases = [];
  for (const c of questions) {
    let r = releases.find((x) => x.id === c.q.release.id);
    if (!r) {
      r = { id: c.q.release.id, at: c.q.release.at, name: SOURCE_NAMES[c.q.series.source] ?? c.q.release.id, cards: [] };
      releases.push(r);
    }
    r.cards.push(c);
  }
  releases.sort((a, b) => a.at - b.at);
  for (const r of releases) {
    const done = r.cards.filter((c) => c.status !== "pending").length;
    r.done = done;
    r.state = done === r.cards.length ? "landed" : "pending";
  }

  const done = questions.filter((c) => c.status === "landed");
  const me = meId ? byId.get(meId) ?? null : null;
  const summary = {
    spectator,
    total: questions.length,
    settled: done.length,
    voided: questions.filter((c) => c.status === "void").length,
    spread: done.reduce((n, c) => n + c.spread.points, 0),
    naive: 0,
  };
  if (!spectator) {
    const own = done.filter((c) => c.mine?.forecast && c.mine.forecast.points !== null);
    summary.points = own.reduce((n, c) => n + c.mine.forecast.points, 0);
    summary.caught = own.filter((c) => verdict(c.mine.forecast, c.print) === "caught").length;
    summary.tried = own.length;
    summary.title = me?.title ?? null;
    summary.goldenAge = me?.golden_age ?? null;
  }

  return {
    turn: model.turn, lockAt: model.lockAt, meId, self, questions, releases, summary, me,
    league: leagueOf(files.league),
    changes: changeLines(files.changes, byId, meId, stateName, self),
    byId,
  };
}

/** The Turn's changes as lines, the viewer's own first: "You are now Governor of Ohio", "Ada: Prince → King". */
export function changeLines(changes, byId, meId, stateName = (s) => s, self = true) {
  if (!changes) return [];
  const you = (id) => self && id === meId;
  const who = (id) => (you(id) ? "You" : byId.get(id)?.name ?? "A Player");
  const lines = [];
  for (const t of changes.titles ?? []) lines.push({ mine: t.player === meId, text: `${who(t.player)}: ${t.from} \u2192 ${t.to}` });
  for (const g of changes.governors ?? []) {
    const state = stateName(g.state);
    lines.push({
      mine: g.player === meId || g.from === meId,
      text: g.player === null ? `${state} has no Governor` : you(g.player) ? `You are now Governor of ${state}` : `${who(g.player)} is now Governor of ${state}`,
    });
  }
  for (const a of changes.golden_ages?.started ?? []) lines.push({ mine: a.player === meId, text: `${who(a.player)}${you(a.player) ? " are" : " is"} in a Golden age` });
  for (const a of changes.golden_ages?.ended ?? []) lines.push({ mine: a.player === meId, text: `${you(a.player) ? "Your" : `${who(a.player)}'s`} Golden age ended after ${a.turns} Turns` });
  return lines.sort((a, b) => Number(b.mine) - Number(a.mine));
}

/** The ids of the Questions that have landed, for telling which Print arrived between two reads. */
export const landedIds = (week) => new Set(week.questions.filter((c) => c.status === "landed").map((c) => c.q.id));

/** The Print of a landed Question with the viewer's Points on it, in the order the map pills need. */
export function pillsOf(week) {
  return week.questions
    .filter((c) => c.status === "landed")
    .map((c) => ({ q: c.q, print: c.print, points: c.mine?.forecast ? c.mine.forecast.points : null }));
}
