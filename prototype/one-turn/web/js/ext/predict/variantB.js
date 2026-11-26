// PROTOTYPE (fnefh/us-game#10) — Variant B "Board": no dock. The map is the board: every Question is a marker on
// its city or state, a thin strip of chips under the top bar, and a popover pinned to the marker with a number
// line you drag on (press = median, pull sideways = range; handles fine-tune). Saving is automatic on release.
import { fmt, fmtPts, fmtScore, range } from "./core.js";
import { esc, h, resultHtml, crowdHtml, leagueHtml, seriesShort, placeName, pointsClass, releaseWhen } from "./ui.js";

export const name = "Board (map markers + drag line)";

export function mount({ app, store, map }) {
  const strip = h("div", "pr pr-b-strip");
  const pop = h("div", "pr pr-b-pop");
  const lg = h("div", "pr pr-b-league");
  pop.hidden = true; lg.hidden = true;
  document.body.append(strip, pop, lg);
  const turnEl = document.getElementById("turn");
  const turnWas = turnEl.innerHTML;
  let sel = null, leagueKind = "all", draft = null, msg = "";

  map.set({ markers: true, selected: null });
  map.highlight(true);
  map.frameAll({ padTop: 110 });

  // Fixed axis per Question: from history and Baselines only, never from the Print (the axis must not leak it).
  const domain = (q) => {
    const vals = q.history.slice(-36).map((p) => p[1]).filter((v) => v != null);
    const lo = Math.min(...vals, q.spread.low, q.naive.value - 3 * q.scale), hi = Math.max(...vals, q.spread.high, q.naive.value + 3 * q.scale);
    return [lo, hi];
  };
  const snap = (q, v) => +v.toFixed(q.series.decimals);

  function renderStrip() {
    const t = store.turnTotals();
    const done = store.qs.filter((q) => store.mine(q.id)).length;
    turnEl.innerHTML = `Turn <b>${esc(store.packet.turn)}</b> · ${store.isLocked() ? "🔒 locked" : `locks in ${store.countdown()}`} · ${done}/10`;
    strip.innerHTML = `<span class="pb-turn">🎯 <b>${esc(store.packet.turn)}</b> ${store.isLocked() ? "🔒" : `· ${store.countdown()} to Lock`}</span>
      ${store.qs.map((q) => {
        const r = store.result(q.id), f = store.mine(q.id), rel = store.relById.get(q.release);
        const tail = r ? `<b class="${pointsClass(r.points)}">${fmtPts(r.points)}</b>` : f ? "✓" : "";
        return `<button class="pb-chip ${sel === q.id ? "on" : ""} ${f ? "done" : ""}" data-q="${q.id}" title="${esc(seriesShort(q))} · ${esc(q.period_label)}">${rel.emoji} ${esc(placeName(q).split(",")[0])} ${tail}</button>`;
      }).join("")}
      ${t.n ? `<span class="pb-total ${pointsClass(t.pts)}">${fmtPts(t.pts)} pts · caught ${t.caught}/${t.forecast}</span>` : ""}
      <button class="pb-lg-btn" data-league-toggle>🏆 League</button>`;
  }

  function axisHtml(q, f) {
    const [lo, hi] = domain(q);
    const X = (v) => Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
    const hist = q.history.slice(-12).filter((p) => p[1] != null);
    const crowd = store.crowd(q.id);
    const print = store.released(q.id) ? store.sim.prints[q.id] : null;
    const ticks = [lo, (lo + hi) / 2, hi].map((v) => `<span style="left:${X(v)}%">${esc(fmt(q, snap(q, v)))}</span>`).join("");
    return `<div class="pb-axis ${store.isLocked() ? "locked" : ""}" data-q="${q.id}">
      <div class="pb-track"></div>
      <div class="pb-spread" style="left:${X(q.spread.low)}%;width:${X(q.spread.high) - X(q.spread.low)}%" title="Spread ${esc(range(q, q.spread))}"></div>
      ${hist.map((p, i) => `<i class="pb-hist" style="left:${X(p[1])}%;opacity:${0.25 + (0.75 * i) / hist.length}" title="${esc(p[0])}: ${esc(fmt(q, p[1]))}"></i>`).join("")}
      <b class="pb-naive" style="left:${X(q.naive.value)}%" title="Naive ${esc(fmt(q, q.naive.value))}">N</b>
      ${crowd ? crowd.filter((r) => r.player.id !== store.me).map((r) => `<i class="pb-crowd k-${r.player.kind}" style="left:${X(r.f.median)}%" title="${esc(r.player.name)} ${esc(range(q, r.f))}"></i>`).join("") : ""}
      ${f ? `<div class="pb-range" style="left:${X(f.low)}%;width:${X(f.high) - X(f.low)}%"></div>
        ${["low", "median", "high"].map((k) => `<span class="pb-h pb-${k}" data-h="${k}" tabindex="0" role="slider" aria-label="${k}" aria-valuenow="${f[k]}" style="left:${X(f[k])}%"></span>`).join("")}` : ""}
      ${print != null ? `<u class="pb-print" style="left:${X(print)}%" title="Print ${esc(fmt(q, print))}">★</u>` : ""}
      <div class="pb-ticks">${ticks}</div>
    </div>`;
  }

  function renderPop() {
    if (!sel) { pop.hidden = true; return; }
    const q = store.qById.get(sel);
    const f = draft || store.mine(q.id);
    const locked = store.isLocked();
    pop.hidden = false;
    pop.innerHTML = `<div class="pb-head"><b>${esc(placeName(q))}</b> · ${esc(seriesShort(q))} · ${esc(q.period_label)}<button class="pb-x" data-close>✕</button></div>
      <div class="muted">${esc(releaseWhen(store, q))} · last ${esc(fmt(q, q.history.at(-1)[1]))} (${esc(q.history.at(-1)[0])})</div>
      ${axisHtml(q, f)}
      <div class="pb-read">${f ? `<b>${esc(range(q, f))}</b> · median ${esc(fmt(q, f.median))}` : locked ? "You skipped this one: it counts as Naive." : "Press on the line for your median, pull sideways to open your range."}</div>
      <div class="muted">Naive ${esc(fmt(q, q.naive.value))} · Spread ${esc(range(q, q.spread))} · scale ${esc(fmtScore(q, q.scale))}</div>
      ${msg ? `<div class="pb-msg">${esc(msg)}</div>` : ""}
      ${resultHtml(store, q)}
      ${locked ? crowdHtml(store, q) : `<div class="pr-hidden">🔒 Others' Forecasts hidden until Lock.</div>`}`;
    place();
  }

  function place() {
    if (!sel || pop.hidden) return;
    const p = map.places.get(sel);
    const [sx, sy] = map.toScreen(p.x, p.y);
    const W = pop.offsetWidth, H = pop.offsetHeight;
    let x = sx + 30, y = sy - H / 2;
    if (x + W > innerWidth - 10) x = sx - W - 30;
    y = Math.max(96, Math.min(innerHeight - H - 70, y));
    pop.style.left = `${Math.max(8, x)}px`;
    pop.style.top = `${y}px`;
  }

  function select(qid, fly = true) {
    sel = qid; draft = null; msg = "";
    map.set({ selected: qid });
    if (qid && fly) map.focus(qid, { padTop: 110 });
    renderStrip(); renderPop();
  }

  // --- dragging on the number line --------------------------------------------------------------------------------
  let drag = null; // {q, mode: "new"|"low"|"median"|"high", x0, v0}
  const valueAt = (q, axis, clientX) => {
    const b = axis.getBoundingClientRect(), [lo, hi] = domain(q);
    return snap(q, lo + Math.max(0, Math.min(1, (clientX - b.left) / b.width)) * (hi - lo));
  };
  pop.addEventListener("pointerdown", (e) => {
    const axis = e.target.closest(".pb-axis");
    if (!axis || store.isLocked()) return;
    const q = store.qById.get(axis.dataset.q);
    const handle = e.target.closest("[data-h]")?.dataset.h;
    const cur = store.mine(q.id);
    const v = valueAt(q, axis, e.clientX);
    if (handle) drag = { q, mode: handle };
    else { drag = { q, mode: "new", v0: v }; draft = { low: v, median: v, high: v }; }
    if (handle) draft = { ...cur };
    renderPop();
    e.preventDefault();
  });
  // The popover re-renders while dragging, so follow the pointer on the window rather than a captured element.
  const onMove = (e) => {
    if (!drag) return;
    const axis = pop.querySelector(".pb-axis");
    const v = valueAt(drag.q, axis, e.clientX);
    if (drag.mode === "new") {
      const d = Math.abs(v - drag.v0);
      draft = { low: snap(drag.q, drag.v0 - d), median: drag.v0, high: snap(drag.q, drag.v0 + d) };
    } else {
      draft = { ...draft, [drag.mode]: v };
      if (draft.low > draft.median) draft.low = draft.median;
      if (draft.high < draft.median) draft.high = draft.median;
      if (drag.mode === "median") { draft.low = Math.min(draft.low, v); draft.high = Math.max(draft.high, v); }
    }
    renderPop();
  };
  const endDrag = async () => {
    if (!drag) return;
    const { q } = drag;
    drag = null;
    try {
      const rc = await store.api.put(q.id, draft);
      msg = `Saved · receipt ${rc.sha256.slice(0, 8)}…`;
    } catch (x) { msg = x.message; }
    draft = null;
    renderPop();
  };
  addEventListener("pointermove", onMove);
  addEventListener("pointerup", endDrag);
  addEventListener("pointercancel", endDrag);
  pop.addEventListener("keydown", async (e) => {
    const k = e.target.dataset?.h;
    if (!k || !["ArrowLeft", "ArrowRight"].includes(e.key) || store.isLocked()) return;
    const q = store.qById.get(sel), f = { ...store.mine(q.id) };
    f[k] = snap(q, f[k] + (e.key === "ArrowRight" ? 1 : -1) * 10 ** -q.series.decimals * (q.series.unit === "claims" ? 50 : 1));
    if (f.low <= f.median && f.median <= f.high) await store.api.put(q.id, f);
    pop.querySelector(`[data-h="${k}"]`)?.focus();
    e.preventDefault();
  });
  pop.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) select(null); });

  strip.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.hasAttribute("data-league-toggle")) { lg.hidden = !lg.hidden; return renderLeague(); }
    if (b.dataset.q) select(sel === b.dataset.q ? null : b.dataset.q);
  });
  function renderLeague() { if (!lg.hidden) lg.innerHTML = leagueHtml(store, leagueKind); }
  lg.addEventListener("click", (e) => {
    const b = e.target.closest("[data-league]");
    if (b) { leagueKind = b.dataset.league; renderLeague(); }
  });

  const offs = [
    app.on("mapclick", (ev) => {
      const qid = map.hit(ev);
      if (!qid) { if (sel) { select(null); return true; } return false; }
      select(qid, false);
      return true;
    }),
    app.on("camera", place),
    store.subscribe(() => { renderStrip(); renderPop(); renderLeague(); }),
    () => { removeEventListener("pointermove", onMove); removeEventListener("pointerup", endDrag); removeEventListener("pointercancel", endDrag); },
  ];
  renderStrip();

  return {
    onEscape() { if (sel) { select(null); return true; } return false; },
    destroy() {
      offs.forEach((f) => f());
      strip.remove(); pop.remove(); lg.remove();
      turnEl.innerHTML = turnWas;
      map.set({ markers: false, selected: null });
    },
  };
}
