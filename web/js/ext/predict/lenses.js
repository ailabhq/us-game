// The two Game lenses (#13 point 8, #24 items 22 and 23), registered with app.registerLens under "Game".
//
// My record colours every place by the sum of the viewer's Points there, over every Question they have settled. A
// state-wide Question fills the state, a metro's own footprint sits over it, and a place with nothing settled has no
// value, so the lens draws it grey. The states the viewer governs are outlined while the lens is on.
//
// Governors is categorical: the Players who govern the most states each get a colour, and everyone else is "other". The
// Human and Agent buttons in its legend hide the Governors of the other kind: those states turn uncoloured, and nobody
// else takes the colour, so a filter never promotes a Player.
//
// A lens cannot be unregistered, so a lens is registered only when there is something to show: Governors once a League
// is read, My record once a signed-in Player has a record.
import { esc } from "../../format.js";
import { createWeekData } from "./week.js";

export const GROUP = { id: "game", name: "Game" };
export const RECORD_ID = "game_record";
export const GOVERNORS_ID = "game_governors";
export const TOP = 12;

const DIVERGING = ["#a8392a", "#d4845f", "#ece4cf", "#86c49a", "#2c9560"];
const PALETTE = ["#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#42d4f4", "#f032e6", "#bfef45", "#fabed4", "#469990", "#dcbeff", "#9a6324"];
const OTHER_COLOR = "#8b8070";
const NONE_COLOR = "#5d6672";

export const KINDS = [
  { id: "all", label: "All" },
  { id: "human", label: "Humans" },
  { id: "agent", label: "Agents" },
];

/** state code ("OH") or FIPS ("39") -> index into app.w.raw.states. */
function stateIndexes(app) {
  const by = new Map();
  app.w.raw.states.forEach((s, i) => {
    if (s.abbr) by.set(s.abbr, i);
    if (s.fips) by.set(s.fips, i);
  });
  return by;
}

/**
 * The rows My record reads: the record's settled and skipped Questions, then the week on show over them, so a Print that
 * has just landed counts before the pipeline rewrites the record. `lookup(turn, id)` is the Question's {place, at}, its
 * place and the instant of its Release, or null. A record row counts only once the clock has passed that Release, as a
 * card and a pill do, so a page whose clock is early shows no Points that the files already hold.
 * Rows are {place, points}; a Void Question and a row with no Points are left out.
 */
export function recordRows(record, week, lookup, now) {
  const rows = new Map();
  for (const r of record?.questions ?? []) {
    if (r.result === "void" || !Number.isFinite(r.points)) continue;
    const q = lookup(r.turn, r.question);
    if (q && now >= q.at) rows.set(`${r.turn}|${r.question}`, { place: q.place, points: r.points });
  }
  for (const c of week?.questions ?? []) {
    if (c.status !== "landed" || !c.mine || (c.mine.forecast && c.mine.forecast.points === null)) continue;
    rows.set(`${week.turn}|${c.q.id}`, { place: c.q.place, points: c.mine.forecast ? c.mine.forecast.points : 0 });
  }
  return [...rows.values()];
}

/** A value for every cell of the map, or null where nothing settled. A metro is over its state. */
export function recordValues(app, rows) {
  const idx = stateIndexes(app);
  const owner = app.w.raw.owner;
  const values = new Array(app.w.grid.size).fill(null);
  const states = new Map();
  const metros = new Map();
  for (const { place, points } of rows) {
    if (place.kind === "state") {
      const i = idx.get(place.state) ?? idx.get(place.id);
      if (i != null) states.set(i, (states.get(i) ?? 0) + points);
    } else {
      const city = app.cityById.get(place.id);
      if (!city) continue;
      const cells = city.footprint?.length ? city.footprint : city.cell != null ? [city.cell] : [];
      const m = metros.get(city.id) ?? { cells, sum: 0 };
      m.sum += points;
      metros.set(city.id, m);
    }
  }
  if (states.size) for (let i = 0; i < values.length; i++) if (owner[i] >= 0 && states.has(owner[i])) values[i] = states.get(owner[i]);
  for (const { cells, sum } of metros.values()) for (const c of cells) values[c] = sum;
  return values;
}

export function recordLens(app, rows) {
  const values = recordValues(app, rows);
  const m = Math.max(1, Math.ceil(values.reduce((a, v) => (v == null ? a : Math.max(a, Math.abs(v))), 0)));
  return {
    id: RECORD_ID,
    name: "My record",
    emoji: "\uD83C\uDFAF",
    format: "int",
    unit: "pts",
    scale: "linear",
    domain: [-m, m],
    ramp: DIVERGING,
    higher_is: "good",
    source: "Forecast game",
    description: "The sum of your Points in each place, over every Question that has settled there. A metro shows its own Points over its state's. The states you govern are outlined.",
    note: "Grey: nothing of yours has settled there.",
    values,
  };
}

/** The Players by number of states governed, most first, ties by League rank then name. `league.governors` is {state: {player, n, standing}}. */
export function governorTally(league) {
  const count = new Map();
  for (const g of Object.values(league?.governors ?? {})) if (g?.player) count.set(g.player, (count.get(g.player) ?? 0) + 1);
  const rows = new Map((league?.players ?? []).map((p) => [p.id, p]));
  return [...count.entries()]
    .map(([id, n]) => ({ id, n, row: rows.get(id) ?? null }))
    .sort((a, b) => b.n - a.n || (a.row?.rank ?? Infinity) - (b.row?.rank ?? Infinity) || (a.row?.name ?? "").localeCompare(b.row?.name ?? ""));
}

/** The Governor as the lens names them: their League name, "(Agent)" after an Agent's, or a short id for a Player the League does not list. */
const governorName = (id, row) => (row ? `${row.name}${row.kind === "agent" ? " (Agent)" : ""}` : `Player ${String(id).slice(0, 4)}`);

/**
 * `kind` is "all", "human" or "agent": the states of the other kind are left without a value, and nobody takes their colour.
 * `cellLabel(i)` is the hover's text for a cell: its state's own Governor, so one in Other is still named.
 */
export function governorsLens(app, league, kind = "all") {
  const tally = governorTally(league);
  const top = tally.slice(0, TOP);
  const categories = top.map((t, k) => ({
    id: t.id,
    name: governorName(t.id, t.row),
    color: PALETTE[k],
    description: `${t.n} state${t.n === 1 ? "" : "s"}`,
  }));
  const rest = tally.slice(TOP).reduce((n, t) => n + t.n, 0);
  categories.push({ id: "other", name: "Other Governors", color: OTHER_COLOR, description: rest ? `${rest} state${rest === 1 ? "" : "s"}` : "No other Governors" });
  if (categories.length < 2) categories.unshift({ id: "none", name: "No Governors yet", color: NONE_COLOR, description: "No Player governs a state yet" });
  const catOf = new Map(categories.map((c, k) => [c.id, k]));
  const idx = stateIndexes(app);
  const players = new Map((league?.players ?? []).map((p) => [p.id, p]));
  const byState = new Map();
  const governorOf = new Map();
  for (const [code, g] of Object.entries(league?.governors ?? {})) {
    const i = idx.get(code);
    if (i == null || !g?.player) continue;
    if (kind !== "all" && players.get(g.player)?.kind !== kind) continue;
    byState.set(i, catOf.get(g.player) ?? catOf.get("other"));
    governorOf.set(i, governorName(g.player, players.get(g.player)));
  }
  const owner = app.w.raw.owner;
  const values = new Array(app.w.grid.size).fill(null);
  if (byState.size) for (let i = 0; i < values.length; i++) if (owner[i] >= 0 && byState.has(owner[i])) values[i] = byState.get(owner[i]);
  const cellLabel = (i) => governorOf.get(owner[i]) ?? null;
  return {
    id: GOVERNORS_ID,
    name: "Governors",
    emoji: "\uD83D\uDC51",
    format: "category",
    scale: "linear",
    domain: [0, categories.length - 1],
    ramp: categories.map((c) => c.color),
    categories,
    cellLabel,
    source: "Forecast game",
    vintage: league?.through ? `through ${league.through}` : undefined,
    description: "The Player who governs each state: the one who leads it with at least five settled Questions there. The top twelve Players get a colour each; the rest are other.",
    note: kind === "all" ? "Grey: no Governor." : `Showing ${kind === "human" ? "Humans" : "Agents"} only; the other Governors' states have no colour.`,
    values,
  };
}

/** The indexes of the states this Player governs, from their League row. */
export function governedStates(app, league, meId) {
  const row = (league?.players ?? []).find((p) => p.id === meId);
  const idx = stateIndexes(app);
  return new Set((row?.governs ?? []).map((c) => idx.get(c)).filter((i) => i != null));
}

/** Every edge between a state in `set` and a cell outside it, as one world-space path. */
export function outlinePath(app, set, Path = globalThis.Path2D) {
  const { grid } = app.w;
  const owner = app.w.raw.owner;
  const path = new Path();
  for (let i = 0; i < grid.size; i++) {
    if (!set.has(owner[i])) continue;
    const cx = grid.cx(i);
    const cy = grid.cy(i);
    for (let d = 0; d < 6; d++) {
      const j = grid.neighbour(i, d);
      if (j >= 0 && owner[j] === owner[i]) continue;
      const [ax, ay] = grid.corners[d];
      const [bx, by] = grid.corners[(d + 1) % 6];
      path.moveTo(cx + ax, cy + ay);
      path.lineTo(cx + bx, cy + by);
    }
  }
  return path;
}

export function filterHtml(kind) {
  const buttons = KINDS.map((k) => `<button type="button" class="pr-gbtn" data-pr="governor-kind" data-kind="${esc(k.id)}" aria-pressed="${k.id === kind}">${esc(k.label)}</button>`).join("");
  return `<div class="pr-gfilter" data-pr="governor-filter" role="group" aria-label="Show Governors of"><span class="pr-gl">Show</span>${buttons}</div>`;
}

/**
 * `data` is createWeekData's (records and packets). The sink is `set(week, fresh)`, called with every new week model
 * and with null when there is none. `now` is the clock the Release gate reads.
 */
export function createLenses(app, { data = createWeekData(), documentRef = globalThis.document, now = Date.now } = {}) {
  let kind = "all";
  let league = null;
  let leagueSig = "";
  let outlines = null; // {set, path}
  let weekNow = null;
  let recordKey = "";
  let overlayOn = false;
  let observer = null;
  const packets = new Map(); // turn -> Promise<Map<question id, {place, at}>>
  const records = new Map(); // player id -> Promise<record|null>

  const outlineOverlay = {
    id: "predict-governed",
    z: 60,
    hidden: false,
    draw(ctx, cam) {
      if (app.state?.lens?.id !== RECORD_ID || !outlines?.path) return;
      const px = 1 / cam.scale;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.lineWidth = 5 * px;
      ctx.strokeStyle = "rgba(12,16,22,.85)";
      ctx.stroke(outlines.path);
      ctx.lineWidth = 2.5 * px;
      ctx.strokeStyle = "#ffe08a";
      ctx.stroke(outlines.path);
    },
  };

  function register(lens) {
    try {
      app.registerLens(lens, { group: GROUP });
    } catch (err) {
      console.warn("predict: a Game lens did not register", err);
    }
  }

  function legend() {
    return documentRef?.getElementById?.("legend") ?? null;
  }

  /** Put the Human/Agent buttons under the Governors legend, wherever the core has just drawn it. */
  function ensureFilter() {
    const el = legend();
    if (!el || app.state?.lens?.id !== GOVERNORS_ID || el.querySelector("[data-pr=governor-filter]")) return;
    el.insertAdjacentHTML("beforeend", filterHtml(kind));
    el.querySelector("[data-pr=governor-filter]").addEventListener("click", (ev) => {
      const b = ev.target?.closest?.("[data-pr=governor-kind]");
      if (b) setKind(b.getAttribute("data-kind"));
    });
  }

  function watchLegend() {
    const el = legend();
    if (observer || !el || typeof globalThis.MutationObserver !== "function") return;
    observer = new MutationObserver(ensureFilter);
    observer.observe(el, { childList: true });
  }

  function setKind(next) {
    if (!KINDS.some((k) => k.id === next) || next === kind) return;
    kind = next;
    if (league) register(governorsLens(app, league, kind));
  }

  function showGovernors(next) {
    const sig = JSON.stringify([next?.governors, (next?.players ?? []).map((p) => [p.id, p.name, p.kind, p.rank])]);
    if (!next || sig === leagueSig) return;
    leagueSig = sig;
    league = next;
    register(governorsLens(app, league, kind));
    watchLegend();
  }

  function packetPlaces(turn) {
    if (!packets.has(turn)) {
      packets.set(turn, data.packet(turn).then((p) => {
        const out = new Map();
        for (const q of p?.questions ?? []) {
          const at = q.series?.place;
          if (at) out.set(q.id, { place: { kind: at.kind, id: String(at.id), name: at.name, state: at.state }, at: Date.parse(q.release?.at) });
        }
        return out;
      }, (err) => {
        packets.delete(turn);
        console.warn(`predict: the packet of ${turn} did not load for My record`, err);
        return new Map();
      }));
    }
    return packets.get(turn);
  }

  async function showRecord(week) {
    const id = week.meId;
    if (!id) return;
    if (!records.has(id)) {
      records.set(id, data.record(id).catch((err) => {
        records.delete(id);
        console.warn("predict: My record did not load", err);
        return null;
      }));
    }
    const record = await records.get(id);
    if (!record && !week.questions.some((c) => c.status === "landed" && c.mine)) return;
    const turns = [...new Set((record?.questions ?? []).map((r) => r.turn))];
    const places = new Map(await Promise.all(turns.map(async (t) => [t, await packetPlaces(t)])));
    if (weekNow !== week) return; // a newer week arrived while the files were loading
    const rows = recordRows(record, week, (turn, qid) => places.get(turn)?.get(qid) ?? null, now());
    const key = JSON.stringify(rows.map((r) => [r.place.id, r.points]));
    if (key !== recordKey) {
      recordKey = key;
      register(recordLens(app, rows));
    }
    setOutlines(week);
  }

  function setOutlines(week) {
    const set = governedStates(app, week.league, week.meId);
    const sig = [...set].sort().join(",");
    if (sig === (outlines?.sig ?? "")) return;
    outlines = set.size ? { sig, set, path: outlinePath(app, set) } : null;
    if (!overlayOn && outlines) {
      app.registerOverlay(outlineOverlay);
      overlayOn = true;
    }
    app.requestDraw();
  }

  return {
    set(week) {
      weekNow = week;
      if (!week) return;
      showGovernors(week.league);
      showRecord(week).catch((err) => console.warn("predict: My record did not load", err));
    },
    ensureFilter,
    setKind,
    get kind() { return kind; },
    outlineOverlay,
  };
}
