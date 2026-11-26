// PROTOTYPE (fnefh/us-game#10): the map side of a Turn, shared by all variants.
// - places: each Question's cells (a metro's footprint, or a whole state) and an anchor point
// - highlight + framing of the Turn's places, focus on one
// - "impact" overlay: once a Release lands, each place's tile carries its new Print, and for a few seconds the
//   Player's result pops up there
// - optional markers for unreleased Questions (variant B uses them as the board)
// - "My record" lens: points per place, listed in the lens picker under a "Game" group
import { fmt, fmtPts } from "./core.js";

const SANS = "-apple-system, 'Segoe UI', system-ui, sans-serif";
const PULSE_MS = 4500;

export function createMap(app, store) {
  const { grid } = app.w;
  const owner = app.w.raw.owner;
  const stateIdx = (abbr) => app.data.states.findIndex((s) => s.abbr === abbr);
  const places = new Map();
  for (const q of store.qs) {
    const pl = q.series.place;
    if (pl.kind === "city") {
      const c = app.cityById.get(pl.id);
      places.set(q.id, { kind: "city", city: c, cells: new Set(c.footprint), x: grid.cx(c.cell), y: grid.cy(c.cell) });
    } else {
      const idx = stateIdx(pl.id);
      const cells = new Set();
      let sx = 0, sy = 0;
      for (let i = 0; i < grid.size; i++) if (owner[i] === idx) { cells.add(i); sx += grid.cx(i); sy += grid.cy(i); }
      places.set(q.id, { kind: "state", state: idx, cells, x: sx / cells.size, y: sy / cells.size });
    }
  }
  // Questions whose place is a city win the click over a state Question on the same ground.
  const qByCity = new Map([...places].filter(([, p]) => p.kind === "city").map(([qid, p]) => [p.city.id, qid]));
  const qByState = new Map([...places].filter(([, p]) => p.kind === "state").map(([qid, p]) => [p.state, qid]));

  let opts = { markers: false, selected: null };
  const pulses = new Map(); // qid → start ms
  let raf = 0;

  const toScreen = (x, y) => {
    const c = app.cam;
    return [c.w / 2 + (x - c.x) * c.scale, c.h / 2 + (y - c.y) * c.scale];
  };
  const turnHighlight = () => {
    const cells = new Set(), states = new Set();
    for (const p of places.values()) p.kind === "city" ? p.cells.forEach((i) => cells.add(i)) : states.add(p.state);
    return { cells, states };
  };

  function frameAll(pad = {}) {
    const b = app.highlightBounds(turnHighlight());
    if (b) app.fitBounds(b.x0, b.y0, b.x1, b.y1, { padLeft: 40, padRight: 40, padTop: 60, padBottom: 90, ...pad });
  }
  function focus(qid, pad = {}) {
    const p = places.get(qid);
    if (!p) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const i of p.cells) { x0 = Math.min(x0, grid.cx(i)); y0 = Math.min(y0, grid.cy(i)); x1 = Math.max(x1, grid.cx(i)); y1 = Math.max(y1, grid.cy(i)); }
    const m = p.kind === "city" ? 260 : 60; // a metro alone is a few hexes: show its surroundings
    app.fitBounds(x0 - m, y0 - m, x1 + m, y1 + m, { padLeft: 30, padRight: 30, padTop: 50, padBottom: 50, ...pad });
  }

  function pill(ctx, x, y, text, { bg = "rgba(16,25,35,.92)", fg = "#efe4c6", border = "#c9a45c", size = 12, bold = false } = {}) {
    ctx.font = `${bold ? "700 " : "600 "}${size}px ${SANS}`;
    const w = ctx.measureText(text).width + size * 1.1, hgt = size * 1.75;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - hgt / 2, w, hgt, hgt / 2);
    ctx.fillStyle = bg; ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = border; ctx.stroke();
    ctx.fillStyle = fg; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(text, x, y + 0.5);
    return w;
  }
  const ptsColor = (p) => (p > 0.5 ? "#5fbf7a" : p < -0.5 ? "#e0715f" : "#b9ab88");

  const overlay = {
    id: "predict-impact", z: 110, space: "screen",
    draw(ctx) {
      const t = performance.now();
      for (const q of store.qs) {
        const p = places.get(q.id);
        const [sx, sy0] = toScreen(p.x, p.y);
        const sy = sy0 + (p.kind === "city" ? 24 : 0); // under the city's banner
        if (sx < -80 || sy < -80 || sx > app.cam.w + 80 || sy > app.cam.h + 80) continue;
        const sel = opts.selected === q.id;
        const rel = store.relById.get(q.release);
        if (store.released(q.id)) {
          const r = store.result(q.id);
          pill(ctx, sx, sy, `${rel.emoji} ${fmt(q, r.print)}`, { border: ptsColor(r.points), size: sel ? 13 : 11.5 });
          const t0 = pulses.get(q.id);
          if (t0 != null && t - t0 < PULSE_MS) {
            const k = (t - t0) / PULSE_MS;
            ctx.save();
            ctx.globalAlpha = k < 0.8 ? 1 : 1 - (k - 0.8) / 0.2;
            const rise = 30 + 16 * Math.min(1, k * 4);
            pill(ctx, sx, sy - rise, `${fmtPts(r.points)} pts`, { bg: ptsColor(r.points), fg: "#10151c", border: "#10151c", size: 15, bold: true });
            ctx.beginPath();
            ctx.arc(sx, sy, 14 + 40 * Math.min(1, k * 2), 0, 2 * Math.PI);
            ctx.strokeStyle = ptsColor(r.points); ctx.globalAlpha *= Math.max(0, 1 - k * 2); ctx.lineWidth = 3; ctx.stroke();
            ctx.restore();
          }
        } else if (opts.markers) {
          const f = store.mine(q.id);
          const txt = f ? `${rel.emoji} ${fmt(q, f.median)}` : `${rel.emoji} ?`;
          pill(ctx, sx, sy, txt, {
            bg: f ? "rgba(36,58,44,.95)" : "rgba(16,25,35,.92)", border: sel ? "#ecd08e" : f ? "#5fbf7a" : "#c9a45c",
            size: sel ? 14 : 12, bold: sel,
          });
          if (store.isLocked()) pill(ctx, sx + 26, sy - 14, "🔒", { size: 9, border: "transparent", bg: "transparent" });
        } else if (sel) {
          ctx.beginPath(); ctx.arc(sx, sy, 16, 0, 2 * Math.PI);
          ctx.strokeStyle = "#ecd08e"; ctx.lineWidth = 2.5; ctx.stroke();
        }
      }
    },
  };

  function animate() {
    cancelAnimationFrame(raf);
    const tick = () => {
      app.requestDraw();
      const live = [...pulses.values()].some((t0) => performance.now() - t0 < PULSE_MS);
      if (live) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  // --- My record lens --------------------------------------------------------------------------------------------
  const LENS_ID = "my_record";
  function buildLens() {
    const values = new Array(grid.size).fill(null);
    // States first, then metros over them, so a metro shows its own Question rather than its state's.
    for (const kind of ["state", "city"]) {
      for (const q of store.qs) {
        const p = places.get(q.id);
        if (p.kind !== kind) continue;
        const r = store.result(q.id);
        if (!r) continue;
        for (const i of p.cells) values[i] = r.points;
      }
    }
    return {
      id: LENS_ID, group: "game", name: "My record", emoji: "🎯", unit: "points", format: "int", scale: "linear",
      domain: [-150, 150], ramp: ["#c0392b", "#e08e6d", "#e9e2cf", "#8fc98a", "#2e8b57"], higher_is: "good",
      source: "", description: "Your points per place on settled Questions (Naive = 0). Grey: not asked, or not settled yet.",
      note: "PROTOTYPE: this Turn only", values,
    };
  }
  let lens = null;
  function refreshLens() {
    const file = app.data.lenses;
    if (!file.groups.some((g) => g.id === "game")) file.groups.push({ id: "game", name: "Game", icon: "g-game" });
    const next = buildLens();
    const k = file.lenses.findIndex((l) => l.id === LENS_ID);
    if (k >= 0) file.lenses[k] = next; else file.lenses.push(next);
    app.lensById.set(LENS_ID, next);
    const wasOn = app.state.lens === lens && lens != null;
    lens = next;
    if (wasOn) app.setLens(next);
  }
  // The lens dock keeps a private id → lens map built at startup, so a lens added later shows in the picker but
  // picks as "no lens". Take the click first. (Finding: v0 needs an app.registerLens() in the fork.)
  const picker = document.getElementById("lens-picker");
  const onPick = (e) => {
    const b = e.target.closest(`button[data-id="${LENS_ID}"]`);
    if (!b) return;
    e.stopImmediatePropagation();
    app.setLens(lens);
    picker.querySelector(".lp-close")?.click();
  };

  const offs = [];
  function install() {
    offs.push(app.registerOverlay(overlay));
    picker.addEventListener("click", onPick, true);
    offs.push(() => picker.removeEventListener("click", onPick, true));
    refreshLens();
    offs.push(store.subscribe((ev) => {
      if (ev.type === "phase" && ev.release) {
        const now = performance.now();
        for (const q of store.qs) if (q.release === ev.release) pulses.set(q.id, now);
        animate();
      }
      if (ev.type === "phase" && !ev.release) pulses.clear();
      refreshLens();
      app.requestDraw();
    }));
  }

  return {
    places, frameAll, focus, toScreen, install,
    showLens: () => app.setLens(lens),
    highlight(on = true) { app.setHighlight(on ? turnHighlight() : null); },
    set(o) { opts = { ...opts, ...o }; app.requestDraw(); },
    get selected() { return opts.selected; },
    // A click on the map → the Question at that place, if any.
    hit(ev) {
      for (const [qid, p] of places) {
        const [sx, sy0] = toScreen(p.x, p.y);
        const sy = sy0 + (p.kind === "city" ? 24 : 0);
        if (Math.hypot(ev.x - sx, ev.y - sy) < 22) return qid;
      }
      if (ev.city && qByCity.has(ev.city.id)) return qByCity.get(ev.city.id);
      if (ev.cell >= 0) for (const [qid, p] of places) if (p.kind === "city" && p.cells.has(ev.cell)) return qid;
      if (ev.state != null && qByState.has(ev.state)) return qByState.get(ev.state);
      return null;
    },
    destroy() { offs.splice(0).forEach((f) => f()); cancelAnimationFrame(raf); app.setHighlight(null); },
  };
}
