// The result line of a settled Question (#24 item 24, #10 point 6). It leads with Points, because a range can catch the
// Print and still lose to Naive (a caught Print at -24 reads oddly when the line opens with "caught it"). Everything
// here returns plain text. The sheet escapes it where it writes it to the DOM.
import { formatValue } from "./data.js";

const MINUS = "\u2212";

/** A whole number of points, with a half rounded away from zero so +14.5 and -14.5 read alike. */
export const wholePoints = (points) => Math.sign(points) * Math.round(Math.abs(points)) || 0;

/** "+76", "−24" or "0": Points as a number alone. A value that rounds to 0 carries no sign. */
export function pointsNumber(points) {
  const n = wholePoints(points);
  return n > 0 ? `+${n.toLocaleString("en-US")}` : n < 0 ? `${MINUS}${Math.abs(n).toLocaleString("en-US")}` : "0";
}

/** "+76 pts", "−24 pts" or "0 pts". */
export const pointsText = (points) => `${pointsNumber(points)} pts`;

/** What a Player is called on a card, in a share and in a link preview: a deleted account is an anonymous Player. */
export const shownName = (name) => (/^deleted player/i.test(String(name)) ? "anonymous Player" : String(name));

/** -1, 0 or 1 for the sign the Points show, so a colour never disagrees with the text. */
export const pointsSign = (points) => Math.sign(wholePoints(points));

/** "neg", "zero" or "pos": the sign the Points show, as the name a `data-sign` hook carries. */
export const signName = (points) => ["neg", "zero", "pos"][pointsSign(points) + 1];

/** A Print or a baseline value in the Series' own unit: "$2.445", "4.3%" or "20,104". */
export function valueText(series, v) {
  const s = formatValue(v, series.decimals);
  return series.unit === "dollars per gallon" ? `$${s}` : series.unit === "percent" ? `${s}%` : s;
}

/** A Score is a distance in the Series' units, so it keeps two more places than the Print when the Print has few. */
export function scoreText(series, score) {
  const places = series.decimals >= 3 ? series.decimals : series.decimals + 2;
  const s = formatValue(score, places);
  return series.unit === "dollars per gallon" ? `$${s}` : series.unit === "percent" ? `${s} pp` : s;
}

/** "caught", "below" (the Print is under the low) or "above" (over the high). The ends count as caught. */
export const verdict = (f, print) => (print < f.low ? "below" : print > f.high ? "above" : "caught");

/**
 * "your range 2.470–2.540", or "your Forecast 2.500" when the low, median and high are one number. `who` names another
 * Player, for a result shared with the viewer: "Ada's range 2.470–2.540".
 */
export function rangeLine(f, decimals, who = null) {
  const at = (v) => formatValue(v, decimals);
  const mine = who === null ? "your" : `${who}'s`;
  return f.low === f.high ? `${mine} Forecast ${at(f.median)}` : `${mine} range ${at(f.low)}\u2013${at(f.high)}`;
}

/** "caught it", or which end of the range the Print fell outside: "your low" for the viewer's Forecast, "the low" for another Player's. */
function verdictText(f, print, who) {
  const v = verdict(f, print);
  return v === "caught" ? "caught it" : `missed it (Print ${v} ${who === null ? "your" : "the"} ${v === "below" ? "low" : "high"})`;
}

/**
 * The line under a Question card, from what the week model holds for it:
 *   mine.forecast: the viewer's Forecast, with `points` and `score`, or null
 *   mine.skipped: the viewer skipped it, so it counted as Naive
 *   status: "pending", "landed" or "void"
 * A viewer with no Forecast (a spectator) reads the Baselines instead of "your range". A Forecast the pipeline has no
 * Score for, a landed Question whose scores.json has no row for the viewer, reads "No score" and carries no Points.
 */
export function resultLine({ series, status, print, reason, mine, naive, spread, releaseAt, who = null }) {
  if (status === "void") return `Void \u00b7 nobody scores on it${reason ? `. ${reason}` : ""}`;
  if (status === "pending") return `Pending \u00b7 the Print is due ${releaseAt}`;
  const printed = `Print ${valueText(series, print)}`;
  if (mine?.forecast) {
    const { forecast: f } = mine;
    if (f.points === null) return `No score for ${who === null ? "your" : `${who}'s`} Forecast \u00b7 ${printed}; ${rangeLine(f, series.decimals, who)} ${verdictText(f, print, who)}`;
    return `${pointsText(f.points)} \u00b7 ${printed}; ${rangeLine(f, series.decimals, who)} ${verdictText(f, print, who)}; Score ${scoreText(series, f.score)} vs Naive ${scoreText(series, naive.score)}`;
  }
  if (mine?.skipped) return `0 pts \u00b7 ${who === null ? "you" : who} skipped it, so it counted as Naive \u00b7 ${printed}; Naive ${valueText(series, naive.value)}, Score ${scoreText(series, naive.score)}`;
  const band = `${formatValue(spread.low, series.decimals)}\u2013${formatValue(spread.high, series.decimals)}`;
  const held = verdict(spread, print) === "caught" ? "caught it" : "missed it";
  return `${printed} \u00b7 Naive ${valueText(series, naive.value)} (Score ${scoreText(series, naive.score)}) \u00b7 Spread ${band} ${held}, ${pointsText(spread.points)}`;
}
