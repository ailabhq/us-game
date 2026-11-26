// PROTOTYPE (fnefh/us-game#10) — Variant A "Ledger": the Turn as a checklist in a left dock, grouped by Release.
// One Question open at a time (accordion), typed low / median / high, Baseline buttons, a receipt line.
// The map follows the list: all places highlighted, the open one framed.
import { fmt, fmtPts, fmtScore, range } from "./core.js";
import { esc, h, spark, resultHtml, crowdHtml, leagueHtml, seriesShort, placeName, releaseWhen, pointsClass } from "./ui.js";

export const name = "Ledger (dock checklist)";

export function mount({ app, store, map }) {
  const dock = app.ui.dock("left", { width: 430, label: "Predict" });
  dock.innerHTML = "";
  const root = h("div", "pr pr-a");
  dock.appendChild(root);
  let open = null, tab = "questions", leagueKind = "all", err = {};

  map.set({ markers: false, selected: null });
  map.highlight(true);
  map.frameAll({ padLeft: 40 });

  function header() {
    const done = store.qs.filter((q) => store.mine(q.id)).length;
    const t = store.turnTotals();
    return `<header class="pa-head">
      <div class="pa-title">🎯 Turn ${esc(store.packet.turn)}</div>
      <div class="pa-sub">${store.isLocked() ? "🔒 Locked Mon 00:00 ET" : `Locks Mon 00:00 ET · in ${store.countdown()}`}
        · <b>${done}/10</b> forecast${store.isLocked() ? "" : " · skips count as Naive"}</div>
      ${t.n ? `<div class="pa-sub">Settled ${t.n}/10 · <b class="${pointsClass(t.pts)}">${fmtPts(t.pts)} pts</b> · range caught ${t.caught}/${t.forecast}</div>` : ""}
      <nav class="pa-tabs"><button data-tab="questions" class="${tab === "questions" ? "on" : ""}">Questions</button><button data-tab="league" class="${tab === "league" ? "on" : ""}">League</button></nav>
    </header>`;
  }

  function row(q) {
    const f = store.mine(q.id), r = store.result(q.id), isOpen = open === q.id;
    const right = r ? `<b class="pts ${pointsClass(r.points)}">${fmtPts(r.points)}</b>`
      : f ? `<span class="mine">${esc(range(q, f))}</span>` : `<span class="todo">${store.isLocked() ? "skipped" : "—"}</span>`;
    return `<li class="pa-row ${isOpen ? "open" : ""} ${f ? "done" : ""}" data-q="${q.id}">
      <button class="pa-line" data-open="${q.id}"><span class="pa-place">${esc(placeName(q))}</span>
        <span class="pa-series">${esc(seriesShort(q))} · ${esc(q.period_label)}</span>${right}</button>
      ${isOpen ? body(q, f) : ""}</li>`;
  }

  function body(q, f) {
    const locked = store.isLocked();
    const step = 10 ** -q.series.decimals;
    const v = (k) => (f ? f[k] : "");
    const rec = f ? `<div class="pa-receipt">Saved v${f.versions.length} · receipt <code title="${f.receipt.sha256}">${f.receipt.sha256.slice(0, 8)}…</code> · ${new Date(f.receipt.server_time).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" })} ET</div>` : "";
    return `<div class="pa-body">
      ${spark(q, { w: 380, h: 96, f, print: store.released(q.id) ? store.sim.prints[q.id] : null, crowd: store.crowd(q.id) })}
      <div class="pa-base">Naive <b>${esc(fmt(q, q.naive.value))}</b> · Spread <b>${esc(range(q, q.spread))}</b> · scale ${esc(fmtScore(q, q.scale))}
        <div class="muted">${esc(q.naive.rule)} · ${esc(q.series.title)} · Release ${esc(releaseWhen(store, q))}</div></div>
      ${store.released(q.id) ? resultHtml(store, q) : ""}
      <form class="pa-form" data-q="${q.id}">
        <label>Low<input name="low" type="number" step="${step}" value="${v("low")}" ${locked ? "disabled" : ""}></label>
        <label>Median<input name="median" type="number" step="${step}" value="${v("median")}" ${locked ? "disabled" : ""}></label>
        <label>High<input name="high" type="number" step="${step}" value="${v("high")}" ${locked ? "disabled" : ""}></label>
        <span class="unit">${esc(q.series.unit)}</span>
        ${locked ? "" : `<div class="pa-actions"><button type="button" data-fill="naive">= Naive</button><button type="button" data-fill="spread">= Spread</button>
          <button type="submit" class="primary">Save</button>${f ? `<button type="button" data-clear>Clear</button>` : ""}</div>
          <details class="pa-why"><summary>Rationale (optional, public after Lock)</summary><textarea name="rationale" maxlength="1000">${esc(f?.rationale || "")}</textarea></details>`}
        ${err[q.id] ? `<div class="err">${esc(err[q.id])}</div>` : ""}
      </form>${rec}
      ${crowdHtml(store, q)}
    </div>`;
  }

  function render() {
    const groups = store.packet.releases.map((r) => {
      const qs = store.qs.filter((q) => q.release === r.id);
      return `<section class="pa-group"><h4>${esc(releaseWhen(store, qs[0]))} · ${esc(r.name)}</h4><ul>${qs.map(row).join("")}</ul></section>`;
    }).join("");
    root.innerHTML = header() + (tab === "league" ? leagueHtml(store, leagueKind) : `<div class="pa-list">${groups}</div>`);
  }

  function setOpen(qid) {
    open = open === qid ? null : qid;
    map.set({ selected: open });
    if (open) map.focus(open, { padLeft: 40 }); else map.frameAll();
    render();
    root.querySelector(".pa-row.open")?.scrollIntoView({ block: "nearest" });
  }

  root.addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.tab) { tab = b.dataset.tab; return render(); }
    if (b.dataset.league) { leagueKind = b.dataset.league; return render(); }
    if (b.dataset.open) return setOpen(b.dataset.open);
    const form = b.closest("form");
    const q = form && store.qById.get(form.dataset.q);
    if (q && b.dataset.fill) {
      const src = b.dataset.fill === "naive" ? { low: q.naive.value, median: q.naive.value, high: q.naive.value } : q.spread;
      for (const k of ["low", "median", "high"]) form.elements[k].value = src[k];
    }
    if (q && b.hasAttribute("data-clear")) { await store.api.del(q.id); }
  });
  root.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target, qid = form.dataset.q, el = form.elements;
    try {
      await store.api.put(qid, { low: el.low.value, median: el.median.value, high: el.high.value, rationale: el.rationale?.value });
      delete err[qid];
    } catch (x) { err[qid] = x.message; render(); }
  });
  const offMap = app.on("mapclick", (ev) => {
    const qid = map.hit(ev);
    if (!qid) return false;
    tab = "questions";
    if (open !== qid) setOpen(qid);
    return true;
  });
  const offStore = store.subscribe(render);
  render();

  return {
    destroy() { offMap(); offStore(); app.ui.undock("left"); map.set({ selected: null }); },
  };
}
