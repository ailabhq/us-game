// PROTOTYPE (fnefh/us-game#10): small pieces every variant may use. Layout stays in each variant.
import { fmt, fmtPts, range, resultLine } from "./core.js";

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export function h(tag, cls, html = "") {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.innerHTML = html;
  return e;
}

export const seriesShort = (q) => ({ eia_gas: "Gas price", bls_laus: "Unemployment rate", dol_claims: "Initial claims" })[q.series.source];
export const placeName = (q) => q.series.place.name;
export const releaseWhen = (store, q) => {
  const r = store.relById.get(q.release);
  const d = new Date(r.scheduled);
  const et = d.toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return `${r.emoji} ${et} ET`;
};
export const pointsClass = (p) => (p == null ? "" : p > 0.5 ? "pos" : p < -0.5 ? "neg" : "zero");

// Last `n` periods of history as a small SVG line, with the next period's Baselines, your Forecast and the Print.
export function spark(q, { w = 360, h = 90, n = 36, f = null, print = null, crowd = null } = {}) {
  const hist = q.history.slice(-n);
  const vals = hist.map((p) => p[1]).filter((v) => v != null);
  const extra = [q.spread.low, q.spread.high, f?.low, f?.high, print, ...(crowd || []).flatMap((r) => [r.f.low, r.f.high])].filter((v) => v != null);
  let lo = Math.min(...vals, ...extra), hi = Math.max(...vals, ...extra);
  const pad = (hi - lo) * 0.08 || 1;
  lo -= pad; hi += pad;
  const X = (i) => 4 + (i / n) * (w - 34), Y = (v) => h - 4 - ((v - lo) / (hi - lo)) * (h - 8);
  let d = "", pen = false;
  hist.forEach(([, v], i) => {
    if (v == null) { pen = false; return; }
    d += `${pen ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`;
    pen = true;
  });
  const gaps = hist.map(([p, v], i) => (v == null ? `<line x1="${X(i)}" x2="${X(i)}" y1="2" y2="${h - 2}" class="sp-gap"><title>${esc(p)}: no Print (2025 lapse)</title></line>` : "")).join("");
  const xn = X(n) + 4;
  const crowdMarks = (crowd || []).map((r) => `<line x1="${xn - 6}" x2="${xn + 14}" y1="${Y(r.f.median)}" y2="${Y(r.f.median)}" class="sp-crowd k-${r.player.kind}"><title>${esc(r.player.name)}: ${esc(range(q, r.f))}</title></line>`).join("");
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Last ${n} periods of ${esc(q.series.title)}">
    <rect x="${xn - 8}" y="${Y(q.spread.high)}" width="24" height="${Math.max(1, Y(q.spread.low) - Y(q.spread.high))}" class="sp-spread"><title>Spread ${esc(range(q, q.spread))}</title></rect>
    <path d="${d}" class="sp-line"/>${gaps}${crowdMarks}
    <circle cx="${xn + 4}" cy="${Y(q.naive.value)}" r="3.2" class="sp-naive"><title>Naive ${esc(fmt(q, q.naive.value))}</title></circle>
    ${f ? `<line x1="${xn + 4}" x2="${xn + 4}" y1="${Y(f.high)}" y2="${Y(f.low)}" class="sp-f"/><circle cx="${xn + 4}" cy="${Y(f.median)}" r="3.6" class="sp-fm"/>` : ""}
    ${print != null ? `<path d="M${xn + 4},${Y(print) - 6}l1.8,4.2 4.4,.4-3.4,2.9 1,4.4-3.8-2.3-3.8,2.3 1-4.4-3.4-2.9 4.4-.4z" class="sp-print"><title>Print ${esc(fmt(q, print))}</title></path>` : ""}
  </svg>`;
}

export function resultHtml(store, q) {
  const r = store.result(q.id);
  if (!r) return "";
  return `<div class="pr-result ${pointsClass(r.points)}"><b class="pts">${fmtPts(r.points)}</b><span>${esc(resultLine(r))}</span></div>`;
}

// Everyone's Forecasts, shown only after Lock.
export function crowdHtml(store, q) {
  const rows = store.crowd(q.id);
  if (!rows) return `<div class="pr-hidden">🔒 Other Players' Forecasts stay hidden until Lock (Mon 00:00 ET).</div>`;
  const print = store.released(q.id) ? store.sim.prints[q.id] : null;
  const vals = rows.flatMap((r) => [r.f.low, r.f.high]).concat(print ?? []);
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const X = (v) => 2 + ((v - lo) / span) * 96;
  return `<div class="pr-crowd"><div class="pr-crowd-h">Forecasts at Lock${print != null ? ` · Print ${esc(fmt(q, print))}` : ""}</div>
    ${rows.map(({ player: p, f }) => `<div class="pc-row ${p.id === store.me ? "me" : ""}" title="${esc(p.model || "")}">
      <span class="pc-name">${kindBadge(p)}${esc(p.name)}</span>
      <span class="pc-bar"><i style="left:${X(f.low)}%;width:${Math.max(0.8, X(f.high) - X(f.low))}%"></i><b style="left:${X(f.median)}%"></b>${print != null ? `<u style="left:${X(print)}%"></u>` : ""}</span>
      <span class="pc-val">${esc(range(q, f))}</span></div>
      ${f.rationale ? `<div class="pc-why">“${esc(f.rationale)}”</div>` : ""}`).join("")}</div>`;
}

export const kindBadge = (p) => `<span class="kind k-${p.kind}" title="${esc(p.kind === "agent" ? `Agent · ${p.model}${p.operator_run ? " · operator-run" : ""}` : p.kind)}">${p.kind === "agent" ? "🤖" : p.kind === "baseline" ? "📏" : "🧑"}</span>`;

export function leagueHtml(store, kind) {
  const rows = store.league(kind);
  const chips = [["all", "All"], ["human", "Humans"], ["agent", "Agents"]]
    .map(([k, l]) => `<button type="button" class="chip ${k === kind ? "on" : ""}" data-league="${k}">${l}</button>`).join("");
  return `<div class="pr-league"><div class="chips">${chips}<span class="hint">rank = points ÷ max(n, 30) · Baselines always shown</span></div>
    <table><thead><tr><th>#</th><th>Player</th><th title="all-time points">pts</th><th>n</th><th title="points ÷ max(n,30)">rank</th><th title="this Turn">Turn</th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr class="${r.p.id === store.me ? "me" : ""} k-${r.p.kind}"><td>${i + 1}</td>
      <td>${kindBadge(r.p)}${esc(r.p.name)}${r.p.operator_run ? ' <span class="tag">operator-run</span>' : ""}${r.provisional ? ' <span class="tag prov">provisional</span>' : ""}</td>
      <td>${Math.round(r.points)}</td><td>${r.n}</td><td>${r.rank.toFixed(1)}</td><td class="${pointsClass(r.turnN ? r.turnPts : null)}">${r.turnN ? fmtPts(r.turnPts) : "–"}</td></tr>`).join("")}
    </tbody></table></div>`;
}
