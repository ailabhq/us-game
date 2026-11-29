// The Release-week timeline (#10 point 1): a summary, one section per Release, a card per Question and the League. It
// reads the week model of week.js and draws nothing it cannot find there. Hooks for tests and lanes are the data-pr
// attributes: week, week-summary, week-who, week-points, release, card, card-fly, spark, spark-print, week-result,
// everyone-toggle, everyone, everyone-row, everyone-more, changes, play-next, league (league.js adds its own), and the
// Share buttons share-turn, share-question and share-player (share.js opens the popover they ask for).
import { esc } from "../../format.js";
import { etLabel, formatValue, periodLabel } from "./data.js";
import { EXCLUDED_BADGE, FILTERS, PAGE, leagueHtml } from "./league.js";
import { pointsSign, pointsText, resultLine, shownName, valueText } from "./results.js";
import { remindLineHtml } from "./remind.js";
import { nextTurnId } from "./week.js";

const SPARK = { w: 460, h: 74, pad: 6, slot: 70 };
const HISTORY = 24;
const SIGN = ["neg", "zero", "pos"];
export const PLAY_TEXT = (id) => `Play Turn ${id} \u00b7 locks Mon 00:00 ET`;

/** The sparkline's y-domain: the history shown, the Baselines, the viewer's range, and the Print only once it has landed. */
export function sparkDomain(c) {
  const values = [
    ...c.q.history.slice(-HISTORY).filter((h) => h.value !== null).map((h) => h.value),
    c.q.naive.value, c.q.spread.low, c.q.spread.high,
  ];
  if (c.mine?.forecast) values.push(c.mine.forecast.low, c.mine.forecast.high);
  if (c.status === "landed") values.push(c.print);
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const pad = (hi - lo || c.q.scale || 1) * 0.1;
  lo -= pad;
  hi += pad;
  if (c.q.series.nonNegative && Math.min(...values) >= 0) lo = Math.max(0, lo);
  return { lo, hi };
}

/**
 * The card's sparkline as SVG text: the history, the Baselines' dot and band in the slot on the right, the viewer's
 * range and median, and the Print. It carries no Print before the Print has landed.
 */
export function sparkSvg(c) {
  const { lo, hi } = sparkDomain(c);
  const { w, h, pad, slot } = SPARK;
  const y = (v) => (pad + ((hi - v) / (hi - lo || 1)) * (h - 2 * pad)).toFixed(1);
  const hist = c.q.history.slice(-HISTORY).filter((p) => p.value !== null);
  const step = hist.length > 1 ? (w - slot - pad * 2) / (hist.length - 1) : 0;
  const points = hist.map((p, i) => `${(pad + i * step).toFixed(1)},${y(p.value)}`).join(" ");
  const cx = w - slot / 2;
  const half = 9;
  const parts = [
    `<polyline class="pr-line" points="${points}" fill="none"/>`,
    `<rect class="pr-spread" x="${cx - half}" y="${y(c.q.spread.high)}" width="${half * 2}" height="${Math.max(1, Number(y(c.q.spread.low)) - Number(y(c.q.spread.high))).toFixed(1)}"/>`,
    `<circle class="pr-naive" cx="${cx}" cy="${y(c.q.naive.value)}" r="3.5" data-pr="spark-naive"/>`,
  ];
  const f = c.mine?.forecast;
  if (f) {
    parts.push(`<rect class="pr-range" x="${cx + half + 4}" y="${y(f.high)}" width="10" height="${Math.max(1, Number(y(f.low)) - Number(y(f.high))).toFixed(1)}" data-pr="spark-range"/>`);
    parts.push(`<line class="pr-median" x1="${cx + half + 2}" x2="${cx + half + 18}" y1="${y(f.median)}" y2="${y(f.median)}"/>`);
  }
  if (c.status === "landed") parts.push(`<circle class="pr-print" cx="${cx + half + 9}" cy="${y(c.print)}" r="4.5" data-pr="spark-print" data-value="${esc(c.print)}"/>`);
  const label = `${c.q.title}: history${c.status === "landed" ? `, Print ${valueText(c.q.series, c.print)}` : ""}${f ? `, your range ${formatValue(f.low, c.q.series.decimals)} to ${formatValue(f.high, c.q.series.decimals)}` : ""}`;
  return `<svg class="pr-spark" data-pr="spark" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}" data-lo="${lo}" data-hi="${hi}">${parts.join("")}</svg>`;
}

/** The result line of a card as the model has it. `who` names the Player when the viewer is not them. */
export function cardLine(c, who = null) {
  return resultLine({
    series: c.q.series, status: c.status, print: c.print, reason: c.reason, mine: c.mine, naive: c.naive, spread: c.spread, releaseAt: etLabel(c.q.release.at), who,
  });
}

const signOf = (c) => (c.status === "landed" && c.mine?.forecast && c.mine.forecast.points !== null ? SIGN[pointsSign(c.mine.forecast.points) + 1] : "none");

function rowHtml(r, series, self = true) {
  const range = r.low === r.high ? formatValue(r.median, series.decimals) : `${formatValue(r.low, series.decimals)}\u2013${formatValue(r.high, series.decimals)}, median ${formatValue(r.median, series.decimals)}`;
  const kind = r.kind === "agent" ? `Agent${r.owner ? ` of ${esc(r.owner)}` : ""}` : r.kind === "baseline" ? "Baseline" : "Human";
  const note = r.kind === "agent" && r.model ? `<small class="pr-model">${esc(r.model)}</small>` : "";
  const why = r.rationale ? `<blockquote class="pr-why" data-pr="rationale">${esc(r.rationale)}</blockquote>` : "";
  return `<li class="pr-erow${r.me ? " pr-me" : ""}" data-pr="everyone-row" data-kind="${esc(r.kind)}">
    <span class="pr-ename"><b>${esc(r.name)}</b>${r.me ? ` <i class="pr-badge">${self ? "you" : "shared"}</i>` : ""} <small>${kind}</small>${r.excluded ? ` ${EXCLUDED_BADGE}` : ""}</span>
    <span class="pr-erange">${esc(range)}</span>
    <span class="pr-epts" data-sign="${r.points === null ? "none" : SIGN[pointsSign(r.points) + 1]}">${r.points === null ? "\u2013" : esc(pointsText(r.points))}</span>
    ${note}${why}
  </li>`;
}

/** "Everyone's Forecasts" of a card: the Baselines, then Players by Points, `shown` of them. */
export function everyoneHtml(c, shown, self = true) {
  const rows = c.rows.slice(0, shown);
  const more = c.rows.length > shown ? `<button type="button" class="pr-linkbtn" data-pr="everyone-more">Show ${Math.min(PAGE, c.rows.length - shown)} more of ${c.rows.length - shown}</button>` : "";
  const none = c.rows.length ? "" : `<li class="pr-sub" data-pr="everyone-empty">No Player forecast this Question.</li>`;
  return `<ol class="pr-erows">${c.baselines.map((b) => rowHtml(b, c.q.series)).join("")}${rows.map((r) => rowHtml(r, c.q.series, self)).join("")}${none}</ol>${more}`;
}

function cardHtml(c, ui) {
  const open = ui.open.has(c.q.id);
  const sign = signOf(c);
  const share = ui.canShare && c.status === "landed"
    ? `<button type="button" class="pr-linkbtn pr-share" data-pr="share-question" aria-haspopup="dialog" aria-label="Share ${esc(c.q.title)}">Share</button>`
    : "";
  return `<article class="pr-wcard" data-pr="card" data-id="${esc(c.q.id)}" data-i="${c.q.index}" data-state="${c.status}"${ui.focus === c.q.id ? ' aria-current="true"' : ""}>
    <button type="button" class="pr-wcard-head" data-pr="card-fly" title="Show ${esc(c.q.placeName)} on the map"><b>${esc(c.q.title)}</b><small>${esc(periodLabel(c.q.period))}</small></button>
    ${sparkSvg(c)}
    <p class="pr-wresult" data-pr="week-result" data-sign="${sign}">${esc(cardLine(c, ui.who))}</p>
    ${share}<button type="button" class="pr-linkbtn" data-pr="everyone-toggle" aria-expanded="${open}">Everyone's Forecasts (${c.rows.length})</button>
    <div class="pr-everyone" data-pr="everyone"${open ? "" : " hidden"}>${open ? everyoneHtml(c, ui.rowsShown.get(c.q.id) ?? PAGE, ui.self) : ""}</div>
  </article>`;
}

const shareTurnButton = `<button type="button" class="pr-linkbtn pr-share" data-pr="share-turn" aria-haspopup="dialog">Share this Turn</button>`;

function summaryHtml(week, ui) {
  const s = week.summary;
  const done = `${s.settled} of ${s.total} settled${s.voided ? ` \u00b7 ${s.voided} void` : ""}`;
  const changes = week.changes.length
    ? `<ul class="pr-changes" data-pr="changes" aria-label="What changed">${week.changes.slice(0, 8).map((l) => `<li${l.mine ? ' class="pr-me"' : ""}>${esc(l.text)}</li>`).join("")}${week.changes.length > 8 ? `<li class="pr-sub">and ${week.changes.length - 8} more</li>` : ""}</ul>`
    : "";
  const share = ui.canShare ? shareTurnButton : "";
  if (s.spectator) {
    return `<section class="pr-weeksum" data-pr="week-summary" data-mode="spectator">
      <p class="pr-sub" data-pr="week-spectator">You are watching Release week. You had no Forecast in this Turn, so the cards show the Baselines.</p>
      <p class="pr-sub">${esc(done)} \u00b7 Spread ${esc(pointsText(s.spread))} \u00b7 Naive 0 pts</p>${share}${changes}
    </section>`;
  }
  const sign = SIGN[pointsSign(s.points) + 1];
  const caught = s.tried ? `ranges caught ${s.caught} of ${s.tried} (aim 80%)` : "no range has been settled yet";
  const golden = s.goldenAge
    ? `Golden age \u00b7 ${s.goldenAge.turns} Turns in a row with positive Points`
    : "No Golden age yet. 3 Turns in a row with positive Points start one.";
  const who = week.self ? "" : `<p class="pr-sub" data-pr="week-who">${esc(shownName(week.me?.name ?? "A Player"))}'s results${s.title ? ` \u00b7 ${esc(s.title)}` : ""}. Their Forecasts are public since the Lock.</p>`;
  const remind = week.self ? remindLineHtml() : "";
  return `<section class="pr-weeksum" data-pr="week-summary" data-mode="mine">${who}
      <div class="pr-points" data-pr="week-points" data-sign="${sign}">${esc(pointsText(s.points))}</div>
      <p class="pr-sub" data-pr="week-counts">${esc(done)} \u00b7 ${esc(caught)}</p>
      <p class="pr-sub" data-pr="golden-line">${esc(golden)}</p>${share}${changes}${remind}
    </section>`;
}

function releaseHtml(r, ui) {
  const state = r.state === "landed" ? "landed" : `pending${r.done ? ` \u00b7 ${r.done} of ${r.cards.length} in` : ""}`;
  return `<section class="pr-release" data-pr="release" data-id="${esc(r.id)}" data-state="${r.state}">
    <h3 class="pr-h3">${esc(r.name)} <small>${esc(etLabel(r.at))}</small> <i class="pr-rstate" data-pr="release-state">${esc(state)}</i></h3>
    ${r.cards.map((c) => cardHtml(c, ui)).join("")}
  </section>`;
}

/** The whole screen. `ui` is {open, rowsShown, focus, filter, shown}, the parts the visitor changes. `share` says Share buttons may show. */
export function weekHtml(week, ui, { stateName, canPlay, playTurn = null, share = true }) {
  const next = playTurn ?? nextTurnId(week.turn);
  const shown = { ...ui, canShare: share && week.summary.settled > 0, who: week.self ? null : shownName(week.me?.name ?? "This Player"), self: week.self };
  return `<section class="pr-week" data-pr="week" data-spectator="${week.summary.spectator}">
    <h2 class="pr-q" tabindex="-1">Release week \u00b7 Turn ${esc(week.turn)}</h2>
    ${summaryHtml(week, shown)}
    ${week.releases.map((r) => releaseHtml(r, shown)).join("")}
    ${leagueHtml({ league: week.league, filter: ui.filter, meId: week.self ? week.meId : null, shown: ui.shown, stateName, share: shown.canShare })}
    <a class="pr-btn pr-primary pr-play" data-pr="play-next" href="#turn=1"${canPlay ? "" : ' aria-disabled="true"'}>${esc(PLAY_TEXT(next))}</a>
  </section>`;
}

/**
 * The screen in `body`. `onPlay()` takes the visitor to the open Turn, `place.frame(q)` flies the map. `update(week)` draws a
 * newer model in place and keeps what the visitor opened, filtered and scrolled to. `playTurn` names the Turn the Play
 * button opens when it is not the one after this week's (a link to an older Release week). `onShare({turn, player,
 * question}, button)` is asked when the visitor presses a Share button: `player` is null for a link anyone may open
 * without a Player, and `question` null for the Turn's own card.
 */
export function mountTimeline({ body, week, place, stateName = (s) => s, canPlay = true, onPlay, onShare, playTurn = null, scroller = body }) {
  const ui = { open: new Set(), rowsShown: new Map(), focus: null, filter: "all", shown: PAGE };
  let current = week;
  const card = (id) => current.questions.find((c) => c.q.id === id);

  /** What names the focused control across a repaint: its tag, its hook, the card it sits on and the League filter it is. */
  function focusKey() {
    const doc = body.ownerDocument;
    const el = doc?.activeElement;
    if (!el || el === body || !body.contains(el)) return null;
    return { tag: el.tagName, pr: el.dataset.pr ?? null, filter: el.dataset.filter ?? null, card: el.closest('[data-pr="card"]')?.dataset.id ?? null };
  }

  const control = (pr, card, filter = null) =>
    [...body.querySelectorAll(`[data-pr="${pr}"]`)].find((el) => (el.closest('[data-pr="card"]')?.dataset.id ?? null) === card && (el.dataset.filter ?? null) === filter) ?? null;

  /** The control to refocus: the same one, else the one that took its place when it left (a "more" button with nothing more). */
  function focusTarget(key) {
    if (key.pr) {
      const same = control(key.pr, key.card, key.filter);
      if (same) return same;
      if (key.pr === "everyone-more") return control("everyone-toggle", key.card);
      if (key.pr === "league-more") return control("league-filter", null, ui.filter);
      return null;
    }
    return key.tag === "H2" ? body.querySelector("h2") : null;
  }

  function paint() {
    const top = scroller.scrollTop;
    const key = focusKey();
    body.innerHTML = weekHtml(current, ui, { stateName, canPlay, playTurn, share: !!onShare });
    scroller.scrollTop = top;
    if (key) focusTarget(key)?.focus({ preventScroll: true });
  }

  /** Mark a card focused and scroll to it. `expand` also opens its Everyone's Forecasts and flies the map there, for a link to one Question. */
  function reveal(id, { expand = false } = {}) {
    ui.focus = id;
    if (expand) ui.open.add(id);
    paint();
    [...body.querySelectorAll('[data-pr="card"]')].find((el) => el.dataset.id === id)?.scrollIntoView?.({ block: "center" });
    if (expand) place?.frame(card(id)?.q);
  }

  /** Who a Share button on this screen speaks for: the Player of a /r/ link, else null (a /t/ link). */
  const sharer = (player) => (current.summary.spectator && player === current.meId ? null : player);

  function onClick(e) {
    const t = e.target.closest?.("[data-pr]");
    if (!t) return;
    const host = t.closest('[data-pr="card"]');
    switch (t.dataset.pr) {
      case "everyone-toggle": {
        const id = host.dataset.id;
        if (ui.open.has(id)) ui.open.delete(id);
        else ui.open.add(id);
        paint();
        return;
      }
      case "everyone-more": {
        const id = host.dataset.id;
        ui.rowsShown.set(id, (ui.rowsShown.get(id) ?? PAGE) + PAGE);
        paint();
        return;
      }
      case "league-filter":
        if (FILTERS.some((f) => f.id === t.dataset.filter)) {
          ui.filter = t.dataset.filter;
          ui.shown = PAGE;
          paint();
        }
        return;
      case "league-more":
        ui.shown += PAGE;
        paint();
        return;
      case "share-turn":
        onShare?.({ turn: current.turn, player: sharer(current.meId), question: null }, t);
        return;
      case "share-question":
        onShare?.({ turn: current.turn, player: sharer(current.meId), question: host.dataset.id }, t);
        return;
      case "share-player":
        onShare?.({ turn: current.turn, player: t.dataset.id, question: null }, t);
        return;
      case "play-next":
        e.preventDefault();
        if (canPlay) onPlay?.();
        return;
      default:
        if (host && !t.closest('[data-pr="everyone"]')) {
          const c = card(host.dataset.id);
          if (c) {
            ui.focus = c.q.id;
            body.querySelectorAll('[data-pr="card"][aria-current]').forEach((el) => el.removeAttribute("aria-current"));
            host.setAttribute("aria-current", "true");
            place.frame(c.q);
          }
        }
    }
  }

  body.addEventListener("click", onClick);
  paint();
  return {
    update(next) {
      current = next;
      paint();
    },
    reveal,
    destroy: () => body.removeEventListener("click", onClick),
  };
}
