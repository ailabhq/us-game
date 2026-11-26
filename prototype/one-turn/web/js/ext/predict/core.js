// PROTOTYPE (fnefh/us-game#10 "Prototype: one turn on the map"): throwaway, never merge.
// Shared model for the three UI variants: the Turn packet (the same file Agents read), a stub of the Worker API
// (in memory, receipts included), a sim clock that walks Open → Lock → each Release, and #5's scoring.
const GAME = new URL("../../../data/game/", import.meta.url);
const ME = "p_you";

export async function loadTurn(turn = "2026-W49") {
  const get = (p) => fetch(new URL(p, GAME)).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${p}: ${r.status}`))));
  const [packet, sim, players] = await Promise.all([
    get(`turns/${turn}/packet.json`), get(`turns/${turn}/PROTOTYPE-sim.json`), get("players.json"),
  ]);
  return { packet, sim, players: players.players };
}

// --- scoring (#5) ----------------------------------------------------------------------------------------------
export const wis = (f, y) =>
  (2 / 3) * (0.5 * Math.abs(y - f.median) + 0.1 * (f.high - f.low) + Math.max(0, f.low - y) + Math.max(0, y - f.high));

// --- formatting ------------------------------------------------------------------------------------------------
export function fmt(q, v, { unit = true } = {}) {
  if (v == null || !Number.isFinite(v)) return "–";
  const s = q.series;
  const n = v.toLocaleString("en-US", { minimumFractionDigits: s.decimals, maximumFractionDigits: s.decimals });
  if (!unit) return n;
  return s.unit === "%" ? `${n}%` : s.unit === "$/gal" ? `$${n}` : n;
}
// Score units: a rate's miss is in percentage points, a price's in dollars, a count in claims.
export function fmtScore(q, v) {
  const u = q.series.unit;
  const d = u === "claims" ? 0 : 3;
  const n = v.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
  return u === "%" ? `${n} pp` : u === "$/gal" ? `$${n}` : `${n} claims`;
}
export const fmtPts = (p) => (p == null ? "–" : `${p > 0 ? "+" : p < 0 ? "−" : "±"}${Math.abs(Math.round(p))}`);
export const range = (q, f) => (f.low === f.high ? fmt(q, f.median) : `${fmt(q, f.low, { unit: false })}–${fmt(q, f.high)}`);

// --- store -----------------------------------------------------------------------------------------------------
export function createStore({ packet, sim, players }) {
  const qs = packet.questions;
  const qById = new Map(qs.map((q) => [q.id, q]));
  const relById = new Map(packet.releases.map((r) => [r.id, r]));
  const playerById = new Map(players.map((p) => [p.id, p]));
  const PHASES = [
    { id: "open", label: "Thu · open", now: "2026-11-26T19:00:00Z" },
    { id: "locked", label: "Mon 0:00 · Lock", now: packet.lock_at },
    ...packet.releases.map((r) => ({ id: r.id, label: `${r.day} · ${r.emoji} ${{ eia_gas: "gas", bls_laus: "metro LAUS", dol_claims: "claims" }[r.source]}`, now: r.scheduled, release: r.id })),
  ];
  const relPhase = new Map(PHASES.map((p, i) => [p.release, i]).filter(([k]) => k));
  let phase = 0;
  const mine = new Map(); // qid → {low, median, high, rationale, versions: [{at, sha}], receipt}
  const subs = new Set();
  const emit = (what) => subs.forEach((fn) => fn(what));

  const isLocked = () => phase >= 1;
  const released = (qid) => phase >= relPhase.get(qById.get(qid).release);
  const now = () => new Date(PHASES[phase].now);

  // Stub of the Worker API: PUT /api/turns/:turn/questions/:id/forecast → receipt. Rejects after Lock, like D1 would.
  const api = {
    async put(qid, f) {
      if (isLocked()) throw new Error("This Question is locked.");
      const low = +f.low, median = +f.median, high = +f.high;
      if (![low, median, high].every(Number.isFinite)) throw new Error("Enter low, median and high.");
      if (!(low <= median && median <= high)) throw new Error("Needs low ≤ median ≤ high.");
      const canon = JSON.stringify({ turn: packet.turn, question: qid, player: ME, low, median, high });
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canon));
      const sha = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
      const at = now().toISOString();
      const prev = mine.get(qid);
      const rec = { low, median, high, rationale: f.rationale || "", versions: [...(prev?.versions || []), { at, sha }], receipt: { sha256: sha, server_time: at } };
      mine.set(qid, rec);
      emit({ type: "forecast", qid });
      return rec.receipt;
    },
    async del(qid) {
      if (isLocked()) throw new Error("This Question is locked.");
      mine.delete(qid);
      emit({ type: "forecast", qid });
    },
  };

  const baseline = (q, id) => (id === "b_naive"
    ? { low: q.naive.value, median: q.naive.value, high: q.naive.value }
    : { ...q.spread });
  // A Player's Forecast on q as published at Lock; null = skipped (counts as Naive).
  function forecastOf(pid, qid) {
    const q = qById.get(qid);
    if (pid === ME) return mine.get(qid) || null;
    if (pid.startsWith("b_")) return baseline(q, pid);
    return sim.crowd[qid].find((r) => r.player === pid) || null;
  }
  function result(qid, pid = ME) {
    if (!released(qid)) return null;
    const q = qById.get(qid), y = sim.prints[qid];
    const f = forecastOf(pid, qid);
    const naive = wis(baseline(q, "b_naive"), y);
    if (!f) return { q, print: y, skipped: true, score: naive, naive, points: 0, caught: null };
    const score = wis(f, y);
    return { q, f, print: y, skipped: false, score, naive, points: (100 * (naive - score)) / q.scale, caught: f.low <= y && y <= f.high };
  }
  // Everyone's Forecasts on q: hidden before Lock (no crowd view), public after.
  function crowd(qid) {
    if (!isLocked()) return null;
    return players.map((p) => ({ player: p, f: forecastOf(p.id, qid) })).filter((r) => r.f);
  }
  function league(kind = "all") {
    const played = mine.size > 0; // skips count as Naive only from a Player's first Forecast on
    const rows = players.map((p) => {
      const prior = sim.prior_league[p.id] || { points: 0, n: 0 };
      let pts = prior.points, n = prior.n, turnPts = 0, turnN = 0;
      for (const q of qs) {
        const r = result(q.id, p.id);
        if (!r) continue;
        if (p.id === ME && !played) continue;
        turnPts += r.points; turnN++;
      }
      pts += turnPts; n += turnN;
      return { p, points: pts, n, turnPts, turnN, rank: pts / Math.max(n, 30), provisional: n < 30 };
    });
    const keep = kind === "all" ? rows : rows.filter((r) => r.p.kind === kind || r.p.kind === "baseline");
    return keep.sort((a, b) => b.rank - a.rank);
  }
  function turnTotals() {
    let pts = 0, n = 0, caught = 0, forecast = 0;
    for (const q of qs) {
      const r = result(q.id);
      if (!r) continue;
      n++; pts += r.points;
      if (!r.skipped) { forecast++; if (r.caught) caught++; }
    }
    return { pts, n, caught, forecast };
  }

  return {
    packet, sim, qs, qById, relById, playerById, PHASES, me: ME, api,
    get phase() { return phase; },
    setPhase(i) { phase = Math.max(0, Math.min(PHASES.length - 1, i)); emit({ type: "phase", phase, release: PHASES[phase].release }); },
    isLocked, released, now, result, crowd, league, turnTotals, forecastOf, mine: (qid) => mine.get(qid) || null,
    countdown() {
      const ms = new Date(packet.lock_at) - now();
      if (ms <= 0) return "locked";
      const h = Math.floor(ms / 3.6e6);
      return `${Math.floor(h / 24)}d ${h % 24}h`;
    },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}

// A result card's one line, the wording "Forecast format and scoring rule" (#5) handed to this prototype.
export function resultLine(r) {
  const q = r.q;
  if (r.skipped) return `Print ${fmt(q, r.print)}; you skipped it, so it counts as Naive (${fmt(q, q.naive.value)}) → ±0 points`;
  const where = r.caught ? "caught it" : r.print < r.f.low ? "missed it (Print below your low)" : "missed it (Print above your high)";
  const what = r.f.low === r.f.high ? `your point ${fmt(q, r.f.median)}` : `your range ${range(q, r.f)}`;
  return `Print ${fmt(q, r.print)}; ${what} ${where}; Score ${fmtScore(q, r.score)} vs Naive ${fmtScore(q, r.naive)} → ${fmtPts(r.points)} points`;
}
