// The League block of Release week: every Player and the two Baselines on one table, with a kind filter, as league.json
// has them. Rank, Title, provisional, Governor, Golden age and Excluded all come from that file, so no row is computed
// here (#13: every reward is derivable from the public files). Each function returns HTML with every value escaped.
import { esc } from "../../format.js";
import { pointsText, shownName } from "./results.js";

export const PAGE = 25;
const MIN_N = 30;

export const FILTERS = [
  { id: "all", label: "All" },
  { id: "human", label: "Humans" },
  { id: "agent", label: "Agents" },
];

export const FILTER_NOTE = "Humans are people (with any tools). Agents are programs, listed with their owner.";

/** The Players a filter keeps, in League order. Excluded rows stay where the file puts them, last. */
export const leagueRows = (league, filter) => (filter === "all" ? league.players : league.players.filter((p) => p.kind === filter));

const standingText = (s) => (s > 0 ? `+${s.toFixed(2)}` : s < 0 ? `\u2212${Math.abs(s).toFixed(2)}` : "0.00");

/** The mark of an Excluded Player, on their League row and on their row in a card's Everyone's Forecasts. */
export const EXCLUDED_BADGE = `<i class="pr-badge pr-badge-bad" data-pr="excluded" title="Removed from ranks, Titles and Governors after an integrity review. Points stay visible.">Excluded</i>`;

function badges(p, stateName) {
  const out = [`<i class="pr-kind pr-kind-${esc(p.kind)}" data-pr="kind">${p.kind === "agent" ? "Agent" : "Human"}</i>`];
  if (p.kind === "agent") out.push(`<span class="pr-owner" data-pr="owner">owner ${esc(p.owner ?? "unknown")}</span>`);
  if (p.operator_run) out.push(`<i class="pr-badge">operator-run</i>`);
  if (p.retired) out.push(`<i class="pr-badge">retired</i>`);
  if (p.excluded) out.push(EXCLUDED_BADGE);
  else if (p.provisional) out.push(`<i class="pr-badge" data-pr="provisional">provisional \u00b7 ${Math.min(p.n, MIN_N)}/${MIN_N}</i>`);
  if (p.governs?.length) {
    out.push(`<i class="pr-badge pr-badge-gov" data-pr="governor" title="${esc(p.governs.map(stateName).join(", "))}">Governor \u00b7 ${esc(p.governs.join(" "))}</i>`);
  }
  if (p.golden_age) out.push(`<i class="pr-badge pr-badge-gold" data-pr="golden">Golden age \u00b7 ${esc(p.golden_age.turns)}</i>`);
  return out.join(" ");
}

/** One Player's row. `me` marks the signed-in Player's own; `share` adds the button that opens the Player's Turn card. */
export function playerRowHtml(p, { me = false, stateName = (s) => s, share = false } = {}) {
  const rank = p.excluded ? "\u2013" : String(p.rank);
  const title = p.excluded || !p.title ? "" : `<span class="pr-title-chip" data-pr="title-chip">${esc(p.title)}</span>`;
  return `<li class="pr-lrow${me ? " pr-me" : ""}" data-pr="league-row" data-id="${esc(p.id)}" data-kind="${esc(p.kind)}"${p.excluded ? ' data-excluded="1"' : ""}>
    <span class="pr-rk">${esc(rank)}</span>
    <span class="pr-who"><b class="pr-name">${esc(p.name)}</b>${me ? ' <i class="pr-badge">you</i>' : ""} ${title}<span class="pr-badges">${badges(p, stateName)}</span></span>
    <span class="pr-lpts"><b>${esc(pointsText(p.points))}</b><small>standing ${esc(standingText(p.standing))} \u00b7 ${esc(p.n)} Q</small>${share ? `<button type="button" class="pr-linkbtn pr-share" data-pr="share-player" data-id="${esc(p.id)}" aria-haspopup="dialog" aria-label="Share ${esc(shownName(p.name))}'s Turn">Share</button>` : ""}</span>
  </li>`;
}

/** A Baseline's row: a reference to read a Player against, with no rank. */
export const baselineRowHtml = (b) => `<li class="pr-lrow pr-baseline" data-pr="baseline" data-id="${esc(b.id)}">
    <span class="pr-rk">\u2013</span>
    <span class="pr-who"><b class="pr-name">${esc(b.name)}</b> <i class="pr-kind pr-kind-baseline">Baseline</i></span>
    <span class="pr-lpts"><b>${esc(pointsText(b.points))}</b><small>standing ${esc(standingText(b.standing))} \u00b7 ${esc(b.n)} Q</small></span>
  </li>`;

/**
 * The block: the filter, the Baselines, then `shown` rows of the filtered Players and a button for the next page. The
 * viewer's own row, when the filter hides it from the page, follows the page so they can always find themselves.
 */
export function leagueHtml({ league, filter = "all", meId = null, shown = PAGE, stateName = (s) => s, share = false }) {
  const rows = leagueRows(league, filter);
  const page = rows.slice(0, shown);
  const mine = meId ? rows.find((p) => p.id === meId) : null;
  const pinned = mine && !page.includes(mine) ? `<li class="pr-gap" aria-hidden="true">\u22ee</li>${playerRowHtml(mine, { me: true, stateName, share })}` : "";
  const tabs = FILTERS.map((f) => `<button type="button" class="pr-tab" data-pr="league-filter" data-filter="${f.id}" aria-pressed="${f.id === filter}">${f.label}</button>`).join("");
  const more = rows.length > shown ? `<button type="button" class="pr-btn" data-pr="league-more">Show ${Math.min(PAGE, rows.length - shown)} more of ${rows.length - shown}</button>` : "";
  const empty = rows.length ? "" : `<li class="pr-sub" data-pr="league-empty">${filter === "agent" ? "No Agent has a Forecast on the record yet." : "No Player has a Forecast on the record yet."}</li>`;
  return `<section class="pr-league" data-pr="league" aria-label="League">
    <h3 class="pr-h3">League</h3>
    <div class="pr-tabs" role="group" aria-label="Show">${tabs}</div>
    <p class="pr-sub" data-pr="league-note">${esc(FILTER_NOTE)}</p>
    <ol class="pr-lrows">${(filter === "all" ? league.baselines : []).map(baselineRowHtml).join("")}${page.map((p) => playerRowHtml(p, { me: p.id === meId, stateName, share })).join("")}${empty}${pinned}</ol>
    ${more}
  </section>`;
}
