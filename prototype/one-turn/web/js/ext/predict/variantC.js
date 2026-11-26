// PROTOTYPE (fnefh/us-game#10) — Variant C "Turn sheet": a guided pass, one Question per screen, in a wide
// right dock. A big history chart is the input: click the next-period slot for your median, drag the fan's edges
// for your range. Baselines are hidden until asked for (to see whether showing them anchors Forecasts). After
// Lock the sheet turns into "Release week": a timeline whose cards fill in as each Release lands.
import { fmt, fmtPts, fmtScore, range } from "./core.js";
import { esc, h, spark, resultHtml, crowdHtml, leagueHtml, seriesShort, placeName, releaseWhen, pointsClass } from "./ui.js";

export const name = "Turn sheet (one at a time, chart input)";
const W = 470, H = 250, N = 36;

export function mount({ app, store, map }) {
  const dock = app.ui.dock("right", { width: 520, label: "Turn" });
  dock.innerHTML = "";
  const root = h("div", "pr pr-c");
  dock.appendChild(root);
  let step = 0, showBase = false, draft = null, leagueKind = "all", msg = "";

  map.set({ markers: false, selected: null });
  map.highlight(true);

  const yDomain = (q) => {
    const vals = q.history.slice(-N).map((p) => p[1]).filter((v) => v != null);
    const lo = Math.min(...vals, q.spread.low, q.naive.value - 3 * q.scale), hi = Math.max(...vals, q.spread.high, q.naive.value + 3 * q.scale);
    const pad = (hi - lo) * 0.06;
    return [lo - pad, hi + pad];
  };
  const geom = (q) => {
    const [lo, hi] = yDomain(q);
    const X = (i) => 46 + (i / (N + 1)) * (W - 70), Y = (v) => 10 + (1 - (v - lo) / (hi - lo)) * (H - 34);
    const V = (y) => lo + (1 - (y - 10) / (H - 34)) * (hi - lo);
    return { lo, hi, X, Y, V };
  };
  const snap = (q, v) => +v.toFixed(q.series.decimals);

  function chart(q, f) {
    const { lo, hi, X, Y } = geom(q);
    const hist = q.history.slice(-N);
    let d = "", pen = false;
    hist.forEach(([, v], i) => { if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`; pen = true; });
    const last = [...hist].reverse().find((p) => p[1] != null), li = hist.lastIndexOf(last);
    const xn = X(N);
    const yt = [0, 0.25, 0.5, 0.75, 1].map((t) => lo + t * (hi - lo));
    const xl = [0, Math.floor(N / 3), Math.floor((2 * N) / 3)].map((i) => `<text x="${X(i)}" y="${H - 6}" class="c-ax" text-anchor="middle">${esc(hist[i][0])}</text>`).join("");
    const print = store.released(q.id) ? store.sim.prints[q.id] : null;
    return `<svg class="c-chart ${store.isLocked() ? "locked" : ""}" viewBox="0 0 ${W} ${H}" data-q="${q.id}">
      ${yt.map((v) => `<line x1="40" x2="${W - 10}" y1="${Y(v)}" y2="${Y(v)}" class="c-grid"/><text x="36" y="${Y(v) + 4}" class="c-ax" text-anchor="end">${esc(fmt(q, snap(q, v), { unit: false }))}</text>`).join("")}
      ${xl}
      <rect x="${xn - 14}" y="10" width="28" height="${H - 34}" class="c-slot"><title>${esc(q.period_label)}: click to set your median</title></rect>
      <text x="${xn}" y="${H - 6}" class="c-ax c-next" text-anchor="middle">${esc(q.period)}</text>
      <path d="${d}" class="c-line"/>
      ${hist.map(([p, v], i) => (v == null ? `<text x="${X(i)}" y="22" class="c-gap" text-anchor="middle">✕<title>${esc(p)}: never printed (2025 lapse)</title></text>` : "")).join("")}
      ${showBase ? `<rect x="${xn - 10}" y="${Y(q.spread.high)}" width="20" height="${Y(q.spread.low) - Y(q.spread.high)}" class="c-spread"/>
        <circle cx="${xn}" cy="${Y(q.naive.value)}" r="4" class="c-naive"/><text x="${xn + 14}" y="${Y(q.naive.value) + 4}" class="c-lbl">Naive</text>` : ""}
      ${f ? `<path d="M${X(li)},${Y(last[1])}L${xn},${Y(f.high)}L${xn},${Y(f.low)}Z" class="c-fan"/>
        <line x1="${X(li)}" y1="${Y(last[1])}" x2="${xn}" y2="${Y(f.median)}" class="c-fline"/>
        ${["high", "median", "low"].map((k) => `<g class="c-h c-${k}" data-h="${k}"><rect x="${xn - 16}" y="${Y(f[k]) - 7}" width="32" height="14" rx="4"/><text x="${xn + 22}" y="${Y(f[k]) + 4}" class="c-lbl">${esc(fmt(q, f[k]))}</text></g>`).join("")}` : ""}
      ${print != null ? `<text x="${xn}" y="${Y(print) + 6}" class="c-print" text-anchor="middle">★</text>` : ""}
    </svg>`;
  }

  function qScreen(q) {
    const f = draft || store.mine(q.id);
    const dots = store.qs.map((x, i) => `<button class="c-dot ${i === step ? "on" : ""} ${store.mine(x.id) ? "done" : ""}" data-step="${i}" title="${esc(placeName(x))}"></button>`).join("");
    return `<header class="c-head"><div>🎯 Turn ${esc(store.packet.turn)} · locks Mon 00:00 ET · in ${store.countdown()}</div>
        <div class="c-dots">${dots}<button class="c-dot review ${step === store.qs.length ? "on" : ""}" data-step="${store.qs.length}" title="Review">✓</button></div></header>
      <div class="c-q">Question ${step + 1} of ${store.qs.length}</div>
      <h2 class="c-title">${esc(seriesShort(q))} in <b>${esc(placeName(q))}</b>, ${esc(q.period_label)}?</h2>
      <div class="muted">${esc(q.series.title)} · ${esc(q.series.unit)} · first Print ${esc(releaseWhen(store, q))}</div>
      ${chart(q, f)}
      <div class="c-read">${f ? `Your Forecast: <b>${esc(range(q, f))}</b> (median ${esc(fmt(q, f.median))})` : "Click the highlighted slot to place your median, then drag the top and bottom handles."}</div>
      <label class="c-base"><input type="checkbox" ${showBase ? "checked" : ""} data-base> Show Baselines${showBase ? ` · Naive ${esc(fmt(q, q.naive.value))} · Spread ${esc(range(q, q.spread))}` : ""}</label>
      ${msg ? `<div class="pb-msg">${esc(msg)}</div>` : ""}
      <footer class="c-nav"><button data-go="-1" ${step === 0 ? "disabled" : ""}>← Back</button>
        <button data-skip>${store.mine(q.id) ? "Clear (counts as Naive)" : "Skip (counts as Naive)"}</button>
        <button class="primary" data-go="1">${step === store.qs.length - 1 ? "Review →" : "Next →"}</button></footer>`;
  }

  function review() {
    const done = store.qs.filter((q) => store.mine(q.id)).length;
    return `<header class="c-head"><div>🎯 Turn ${esc(store.packet.turn)} · review</div></header>
      <h2 class="c-title">${done} of 10 forecast</h2>
      <p class="muted">Edit anything until Lock, Mon 00:00 ET. Skipped Questions count as Naive (0 points, still counted in n). Nobody sees your Forecasts, or theirs, until Lock.</p>
      <table class="c-rev"><thead><tr><th>Question</th><th>You</th><th>Naive</th><th></th></tr></thead><tbody>
      ${store.qs.map((q, i) => { const f = store.mine(q.id); return `<tr><td>${esc(store.relById.get(q.release).emoji)} ${esc(placeName(q))} · ${esc(seriesShort(q))}</td>
        <td>${f ? esc(range(q, f)) : '<span class="muted">skip → Naive</span>'}</td><td>${esc(fmt(q, q.naive.value))}</td><td><button data-step="${i}">Edit</button></td></tr>`; }).join("")}
      </tbody></table>`;
  }

  function releaseWeek() {
    const t = store.turnTotals();
    const rel = store.packet.releases.map((r) => {
      const qs = store.qs.filter((q) => q.release === r.id);
      const landed = store.released(qs[0].id);
      return `<section class="c-rel ${landed ? "landed" : ""}"><h4>${esc(releaseWhen(store, qs[0]))} · ${esc(r.name)} ${landed ? "· landed" : "· pending"}</h4>
        ${qs.map((q) => {
          const r2 = store.result(q.id), f = store.mine(q.id);
          return `<div class="c-card ${r2 ? pointsClass(r2.points) : ""}"><div class="c-card-h"><b>${esc(placeName(q))}</b> · ${esc(seriesShort(q))} · ${esc(q.period_label)}
            ${r2 ? `<b class="pts ${pointsClass(r2.points)}">${fmtPts(r2.points)}</b>` : `<span class="muted">${f ? `you: ${esc(range(q, f))}` : "skipped → Naive"}</span>`}</div>
            ${spark(q, { w: 440, h: 64, f, print: r2 ? r2.print : null, crowd: store.crowd(q.id) })}
            ${resultHtml(store, q)}
            <details><summary>Everyone's Forecasts</summary>${crowdHtml(store, q)}</details></div>`;
        }).join("")}</section>`;
    }).join("");
    return `<header class="c-head"><div>🎯 Turn ${esc(store.packet.turn)} · 🔒 locked · Release week</div></header>
      <div class="c-sum"><div><b class="${pointsClass(t.pts)}">${fmtPts(t.pts)}</b><span>points</span></div>
        <div><b>${t.n}/10</b><span>settled</span></div><div><b>${t.forecast ? `${t.caught}/${t.forecast}` : "–"}</b><span>ranges caught (aim 80%)</span></div></div>
      ${rel}<h4>League</h4>${leagueHtml(store, leagueKind)}`;
  }

  function render() {
    if (store.isLocked()) { root.innerHTML = releaseWeek(); return; }
    root.innerHTML = step >= store.qs.length ? review() : qScreen(store.qs[step]);
  }
  function go(i) {
    step = Math.max(0, Math.min(store.qs.length, i));
    draft = null; msg = "";
    if (step < store.qs.length) { map.set({ selected: store.qs[step].id }); map.focus(store.qs[step].id, { padRight: 40 }); }
    else { map.set({ selected: null }); map.frameAll(); }
    render();
  }

  // --- chart input ------------------------------------------------------------------------------------------------
  let drag = null;
  const vAt = (q, e) => {
    const svg = root.querySelector(".c-chart"), b = svg.getBoundingClientRect();
    return snap(q, geom(q).V(((e.clientY - b.top) / b.height) * H));
  };
  root.addEventListener("pointerdown", (e) => {
    const svg = e.target.closest(".c-chart");
    if (!svg || store.isLocked()) return;
    const q = store.qById.get(svg.dataset.q);
    const hnd = e.target.closest("[data-h]")?.dataset.h;
    const cur = store.mine(q.id);
    if (hnd && cur) { drag = { q, k: hnd }; draft = { ...cur }; }
    else if (e.target.closest(".c-slot") || e.target.closest(".c-fan")) {
      const v = vAt(q, e);
      const w = cur ? (cur.high - cur.low) / 2 : 0;
      draft = { low: snap(q, v - w), median: v, high: snap(q, v + w) };
      drag = { q, k: cur ? "median" : "fresh" };
    } else return;
    render();
    e.preventDefault();
  });
  const onMove = (e) => {
    if (!drag) return;
    const v = vAt(drag.q, e);
    if (drag.k === "fresh") { const d = Math.abs(v - draft.median); draft = { low: snap(drag.q, draft.median - d), median: draft.median, high: snap(drag.q, draft.median + d) }; }
    else if (drag.k === "median") { const lw = draft.median - draft.low, hw = draft.high - draft.median; draft = { low: snap(drag.q, v - lw), median: v, high: snap(drag.q, v + hw) }; }
    else {
      draft = { ...draft, [drag.k]: v };
      if (drag.k === "low") draft.low = Math.min(draft.low, draft.median);
      if (drag.k === "high") draft.high = Math.max(draft.high, draft.median);
    }
    render();
  };
  const onUp = async () => {
    if (!drag) return;
    const { q } = drag;
    drag = null;
    try { const rc = await store.api.put(q.id, draft); msg = `Saved v${store.mine(q.id).versions.length} · receipt ${rc.sha256.slice(0, 8)}…`; }
    catch (x) { msg = x.message; }
    draft = null;
    render();
  };
  addEventListener("pointermove", onMove);
  addEventListener("pointerup", onUp);

  root.addEventListener("click", async (e) => {
    const b = e.target.closest("button, input[data-base]");
    if (!b) return;
    if (b.dataset.base !== undefined && b.matches("input")) { showBase = b.checked; return render(); }
    if (b.dataset.step) return go(+b.dataset.step);
    if (b.dataset.go) return go(step + +b.dataset.go);
    if (b.hasAttribute("data-skip")) { if (store.mine(store.qs[step].id)) await store.api.del(store.qs[step].id); return go(step + 1); }
    if (b.dataset.league) { leagueKind = b.dataset.league; render(); }
  });
  const offs = [
    app.on("mapclick", (ev) => {
      const qid = map.hit(ev);
      if (!qid) return false;
      if (store.isLocked()) { root.querySelector(`.c-card`)?.scrollIntoView(); map.set({ selected: qid }); return true; }
      go(store.qs.findIndex((q) => q.id === qid));
      return true;
    }),
    store.subscribe((ev) => { if (ev.type === "phase" && store.isLocked()) map.frameAll(); render(); }),
    () => { removeEventListener("pointermove", onMove); removeEventListener("pointerup", onUp); },
  ];
  go(0);

  return { destroy() { offs.forEach((f) => f()); app.ui.undock("right"); map.set({ selected: null }); } };
}
