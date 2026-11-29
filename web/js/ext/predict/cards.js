// Share cards (#21 point 3): a Turn card and a Question card, drawn at 1600x900 on a canvas of the page's own, with the
// caption strip and the frame size of the map's share image (web/js/app/share.js, which this file imports from and does
// not change). Nothing here reaches the network: the fonts are system fonts, the picture is lines and text.
//
// A card is built in two steps. `turnCardSpec` and `questionCardSpec` read the week model (week.js) into a plain
// spec of strings, numbers and states, and `drawCard(ctx, spec)` draws a spec on any 2d context. Every string a Player
// controls (a name, an owner) is stripped of control and bidi characters in the spec, and canvas text is never markup.
import { CAPTION_H, IMG_H, IMG_W, siteLabel } from "../../app/share.js";
import { etLabel, formatValue, periodLabel } from "./data.js";
import { pointsSign, pointsText, scoreText, shownName, valueText, verdict } from "./results.js";

export const CARD = { w: IMG_W, h: IMG_H, caption: CAPTION_H, body: IMG_H - CAPTION_H };
export const SCENARIO_STAMP = "Scenario \u00b7 practice";
const HISTORY = 24;
const SERIF = '"Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif';
const SANS = '-apple-system, "Segoe UI", system-ui, sans-serif';
const INK = "#f3e6c4";
const MUTED = "#b9ab88";
const GOLD = "#c9a45c";
const SIGN_COLOR = ["#f29b8f", "#d8cba8", "#8fd694"];
const MARGIN = 72;

// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const clean = (s) => String(s ?? "").replace(UNSAFE, " ").trim().slice(0, 120);

// --- the specs ---------------------------------------------------------------------------------------------------

/** A Player as a card shows them: the name (an anonymous Player for a deleted account), kind, owner, Title and marks. */
function playerFacts(week, id) {
  const row = week.byId.get(id) ?? week.questions.flatMap((c) => c.rows).find((r) => r.id === id);
  const name = row ? shownName(row.name) : `Player ${String(id).slice(0, 4)}`;
  const agent = row?.kind === "agent";
  return {
    name: clean(name),
    kind: agent ? "agent" : "human",
    owner: agent && row.owner ? clean(shownName(row.owner)) : null,
    title: row && !row.excluded && row.title ? clean(row.title) : null,
    excluded: !!row?.excluded,
    goldenAge: row?.golden_age?.turns ?? null,
    governs: Array.isArray(row?.governs) ? row.governs.map(clean) : [],
  };
}

const kindLine = (who) => (who.kind === "agent" ? `Agent${who.owner ? ` of ${who.owner}` : ""}` : "Human");

/** One bar of a Turn card per Question: Points once it landed, "void", or empty while the Print is due. */
function barOf(c, playerId) {
  const place = clean(c.q.placeName.replace(/ metro$/, ""));
  if (c.status === "void") return { label: place, state: "void", points: null };
  if (c.status !== "landed") return { label: place, state: "pending", points: null };
  if (!playerId) return { label: place, state: "landed", points: c.spread.points };
  const row = c.rows.find((r) => r.id === playerId);
  return { label: place, state: "landed", points: row ? row.points : 0 };
}

/**
 * The Turn card of `playerId` in `week` (a week model), or of the Turn alone for a spectator (`playerId` null, where the
 * bars are the Spread's). A Turn with no Print yet has no card to make: the caller shows it only once a Question landed.
 * Void Questions read "void" and Questions whose Print is due are empty bars.
 */
export function turnCardSpec(week, playerId = null) {
  const s = week.summary;
  const bars = week.questions.map((c) => barOf(c, playerId));
  const total = bars.reduce((n, b) => n + (b.points ?? 0), 0);
  const settled = `${s.settled} of ${s.total} settled`;
  const who = playerId ? playerFacts(week, playerId) : null;
  const marks = [];
  if (who?.goldenAge) marks.push(`Golden age \u00b7 ${who.goldenAge} Turns`);
  if (who?.governs.length) marks.push(`Governor \u00b7 ${who.governs.join(" ")}`);
  return {
    kind: "turn", stamp: null, turn: week.turn, heading: `Turn ${week.turn}`, kicker: `TURN ${week.turn} \u00b7 RELEASE WEEK`, caption: `Turn ${week.turn} \u00b7 Release week`,
    who, points: playerId ? total : null, headPoints: playerId ? pointsText(total) : null, settled, voided: s.voided,
    sub: playerId ? kindLine(who) : `Spread ${pointsText(s.spread)} \u00b7 Naive 0 pts`, bars, marks,
  };
}

/** A Scenario's result as a Turn card: its title, the Points and one bar a Question, with the practice stamp. */
export function scenarioCardSpec({ title, result }) {
  const bars = result.cards.map((c) => ({ label: clean(c.q.placeName.replace(/ metro$/, "")), state: "landed", points: c.yours.points }));
  const n = result.cards.length;
  return {
    kind: "turn", stamp: SCENARIO_STAMP, turn: clean(title), heading: clean(title), kicker: `SCENARIO \u00b7 ${clean(title).toUpperCase()}`, caption: `${SCENARIO_STAMP} \u00b7 ${clean(title)}`,
    who: null, points: result.total, headPoints: pointsText(result.total), settled: `${n} of ${n} settled`, voided: 0,
    sub: `Spread ${pointsText(result.spreadTotal)} \u00b7 not counted in any League`, bars, marks: [],
  };
}

/**
 * The card of one landed or void Question: its history, the Naive mark, the Spread's band, the Player's range and the
 * Print, with the Points. `playerId` null reads the Baselines, for a link no Player owns.
 */
export function questionCardSpec(week, questionId, playerId = null) {
  const c = week.questions.find((x) => x.q.id === questionId);
  if (!c) return null;
  const { q } = c;
  const d = q.series.decimals;
  const who = playerId ? playerFacts(week, playerId) : null;
  const row = playerId ? c.rows.find((r) => r.id === playerId) : null;
  const landed = c.status === "landed";
  const lines = [];
  let big;
  if (c.status === "void") {
    big = { label: "Void", text: "void", sign: 1 };
    lines.push(c.reason ? clean(c.reason) : "Nobody scores on this Question.");
  } else {
    const points = !landed ? null : playerId ? (row ? row.points : 0) : c.spread.points;
    big = { label: who ? who.name : "Spread", text: points === null ? "pending" : pointsText(points), sign: points === null ? 1 : pointsSign(points) + 1 };
    if (landed) {
      lines.push(`Print ${valueText(q.series, c.print)}`);
      lines.push(`Naive ${valueText(q.series, c.naive.value)} \u00b7 Score ${scoreText(q.series, c.naive.score)}`);
      if (row) {
        const rangeText = row.low === row.high ? formatValue(row.median, d) : `${formatValue(row.low, d)}\u2013${formatValue(row.high, d)}`;
        lines.push(`Range ${rangeText} ${verdict(row, c.print) === "caught" ? "caught it" : "missed it"}`);
        lines.push(`Score ${scoreText(q.series, row.score)}`);
      } else if (playerId) lines.push("Skipped, so it counted as Naive");
      else lines.push(`Spread ${formatValue(c.spread.low, d)}\u2013${formatValue(c.spread.high, d)} ${verdict(c.spread, c.print) === "caught" ? "caught it" : "missed it"}`);
    } else lines.push(`The Print is due ${etLabel(q.release.at)}`);
  }
  return {
    kind: "question", stamp: null, turn: week.turn, kicker: `QUESTION \u00b7 TURN ${week.turn}`, caption: `${clean(q.title)}, ${periodLabel(q.period)}`,
    title: clean(q.title), period: periodLabel(q.period), released: `Release ${etLabel(q.release.at)}`, decimals: d, series: q.series,
    status: c.status, history: q.history.slice(-HISTORY).filter((h) => h.value !== null).map((h) => h.value),
    naive: c.naive.value, spread: { low: c.spread.low, high: c.spread.high }, print: landed ? c.print : null,
    forecast: row ? { low: row.low, median: row.median, high: row.high } : null, who, big, lines,
  };
}

/** The card as words, for a screen reader and for a test: every string the card draws. */
export function cardText(spec) {
  if (spec.kind === "turn") {
    const head = spec.headPoints ? `${spec.headPoints} \u00b7 ${spec.settled}` : spec.settled;
    return [spec.stamp, spec.who?.name, head, spec.sub, ...spec.marks].filter(Boolean).join(". ");
  }
  return [spec.who?.name, spec.title, spec.period, `${spec.big.label} ${spec.big.text}`, ...spec.lines].filter(Boolean).join(". ");
}

// --- drawing -----------------------------------------------------------------------------------------------------

function fit(ctx, text, max) {
  const s = String(text);
  if (ctx.measureText(s).width <= max) return s;
  let t = s.slice(0, 200);
  while (t.length > 1 && ctx.measureText(`${t}\u2026`).width > max) t = t.slice(0, -1);
  return `${t}\u2026`;
}

function text(ctx, s, x, y, { font, color = INK, align = "left", max = CARD.w - 2 * MARGIN } = {}) {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(fit(ctx, s, max), x, y);
}

function frame(ctx, spec) {
  const g = ctx.createLinearGradient(0, 0, 0, CARD.body);
  g.addColorStop(0, "#12365a");
  g.addColorStop(1, "#0b1f35");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, CARD.w, CARD.body);
  const y0 = CARD.body;
  const strip = ctx.createLinearGradient(0, y0, 0, CARD.h);
  strip.addColorStop(0, "#24364a");
  strip.addColorStop(1, "#111a25");
  ctx.fillStyle = strip;
  ctx.fillRect(0, y0, CARD.w, CARD.caption);
  ctx.fillStyle = GOLD;
  ctx.fillRect(0, y0, CARD.w, 3);
  const cy = y0 + CARD.caption / 2 + 3;
  text(ctx, spec.caption, MARGIN, cy + 10, { font: `bold 34px ${SERIF}`, color: "#ecd08e", max: 980 });
  text(ctx, siteLabel(), CARD.w - MARGIN, cy - 4, { font: `bold 28px ${SERIF}`, color: GOLD, align: "right", max: 460 });
  text(ctx, "Forecast the next Turn before it locks", CARD.w - MARGIN, cy + 26, { font: `italic 20px ${SERIF}`, color: MUTED, align: "right", max: 460 });
  text(ctx, spec.kicker, MARGIN, 66, { font: `bold 24px ${SANS}`, color: GOLD, max: 1000 });
  if (spec.stamp) stamp(ctx, spec.stamp);
}

/** The practice stamp: a tilted gold frame at the top right, so a Scenario card cannot be taken for a Turn's. */
function stamp(ctx, label) {
  ctx.save();
  ctx.translate(CARD.w - MARGIN - 190, 108);
  ctx.rotate(-0.07);
  ctx.strokeStyle = GOLD;
  ctx.lineWidth = 4;
  ctx.strokeRect(-190, -42, 380, 84);
  text(ctx, label, 0, 14, { font: `bold 38px ${SERIF}`, color: "#ecd08e", align: "center", max: 350 });
  ctx.restore();
}

function pill(ctx, label, x, y, color) {
  ctx.font = `bold 22px ${SANS}`;
  const w = ctx.measureText(label).width + 28;
  ctx.fillStyle = color;
  ctx.fillRect(x - w, y - 26, w, 38);
  text(ctx, label, x - w / 2, y + 1, { font: `bold 22px ${SANS}`, color: "#120d06", align: "center", max: w });
  return w;
}

function drawWho(ctx, who, y) {
  text(ctx, who.name, MARGIN, y, { font: `bold 62px ${SERIF}`, max: 900 });
  let x = CARD.w - MARGIN;
  if (who.excluded) x -= pill(ctx, "Excluded", x, y - 6, "#e0786b") + 12;
  if (who.title) pill(ctx, who.title, x, y - 6, GOLD);
}

function drawTurn(ctx, spec) {
  if (spec.who) drawWho(ctx, spec.who, 150);
  else text(ctx, spec.heading, MARGIN, 150, { font: `bold 62px ${SERIF}`, max: 900 });
  if (spec.headPoints) {
    ctx.font = `bold 72px ${SERIF}`;
    const lead = `${spec.headPoints} \u00b7 `;
    const w = Math.min(ctx.measureText(lead).width, 760);
    const tail = spec.voided ? `${spec.settled} \u00b7 ${spec.voided} void` : spec.settled;
    text(ctx, lead, MARGIN, 270, { font: `bold 72px ${SERIF}`, color: SIGN_COLOR[pointsSign(spec.points) + 1], max: 760 });
    text(ctx, tail, MARGIN + w, 270, { font: `bold 72px ${SERIF}`, max: CARD.w - 2 * MARGIN - w });
  } else text(ctx, spec.voided ? `${spec.settled} \u00b7 ${spec.voided} void` : spec.settled, MARGIN, 270, { font: `bold 72px ${SERIF}` });
  text(ctx, spec.sub, MARGIN, 322, { font: `28px ${SANS}`, color: MUTED });
  drawBars(ctx, spec.bars, { x: MARGIN, y: 360, w: CARD.w - 2 * MARGIN, h: 330 });
  if (spec.marks.length) text(ctx, spec.marks.join("   \u00b7   "), MARGIN, 744, { font: `bold 28px ${SERIF}`, color: "#ecd08e" });
}

/** One bar per Question around a zero line: up for Points above zero, down below, a dashed box for "void", an outline while pending. */
function drawBars(ctx, bars, box) {
  const n = Math.max(1, bars.length);
  const slot = box.w / n;
  const bw = Math.min(110, slot * 0.62);
  const reach = Math.max(1, ...bars.map((b) => Math.abs(b.points ?? 0)));
  const up = box.h * 0.46;
  const zero = box.y + box.h * 0.5;
  ctx.strokeStyle = "rgba(236,208,142,.35)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(box.x, zero);
  ctx.lineTo(box.x + box.w, zero);
  ctx.stroke();
  bars.forEach((b, i) => {
    const cx = box.x + slot * (i + 0.5);
    if (b.state === "landed") {
      const h = Math.max(3, (Math.abs(b.points) / reach) * up);
      const pos = b.points >= 0;
      ctx.fillStyle = SIGN_COLOR[pointsSign(b.points) + 1];
      ctx.fillRect(cx - bw / 2, pos ? zero - h : zero, bw, h);
      text(ctx, pointsText(b.points).replace(" pts", ""), cx, pos ? zero - h - 10 : zero + h + 26, { font: `bold 22px ${SANS}`, align: "center", max: slot - 6 });
    } else {
      ctx.save();
      ctx.setLineDash(b.state === "void" ? [8, 6] : []);
      ctx.strokeStyle = MUTED;
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - bw / 2, zero - 28, bw, 56);
      ctx.restore();
      text(ctx, b.state === "void" ? "void" : "due", cx, zero + 8, { font: `bold 22px ${SANS}`, color: MUTED, align: "center", max: bw - 6 });
    }
    text(ctx, b.label, cx, box.y + box.h + 30, { font: `20px ${SANS}`, color: MUTED, align: "center", max: slot - 8 });
  });
}

/** The chart of a Question card: the history as a line, then a column each for the Spread, the Player's range and the Print, and Naive as a dashed rule across. */
function drawChart(ctx, spec, box) {
  const values = [...spec.history, spec.naive, spec.spread.low, spec.spread.high];
  if (spec.forecast) values.push(spec.forecast.low, spec.forecast.high);
  if (spec.print !== null) values.push(spec.print);
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi === lo) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * 0.1;
  lo -= pad;
  hi += pad;
  const y = (v) => box.y + box.h - ((v - lo) / (hi - lo)) * box.h;
  const histW = box.w * 0.56;
  ctx.fillStyle = "rgba(0,0,0,.22)";
  ctx.fillRect(box.x, box.y, box.w, box.h);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(236,208,142,.18)";
  for (let i = 0; i < 4; i += 1) {
    const v = lo + ((hi - lo) * i) / 3;
    ctx.beginPath();
    ctx.moveTo(box.x, y(v));
    ctx.lineTo(box.x + box.w, y(v));
    ctx.stroke();
    text(ctx, formatValue(v, spec.decimals), box.x + 8, y(v) - 6, { font: `16px ${SANS}`, color: MUTED, max: 140 });
  }
  if (spec.history.length) {
    ctx.strokeStyle = "#9fb7d1";
    ctx.lineWidth = 3;
    ctx.beginPath();
    spec.history.forEach((v, i) => {
      const x = box.x + 60 + (histW - 60) * (spec.history.length === 1 ? 1 : i / (spec.history.length - 1));
      if (i === 0) ctx.moveTo(x, y(v));
      else ctx.lineTo(x, y(v));
    });
    ctx.stroke();
  }
  const col = (f) => box.x + box.w * f;
  // Naive: a dashed rule across, marked.
  ctx.save();
  ctx.setLineDash([10, 8]);
  ctx.strokeStyle = "#e6e0c8";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(box.x, y(spec.naive));
  ctx.lineTo(box.x + box.w, y(spec.naive));
  ctx.stroke();
  ctx.restore();
  text(ctx, `Naive ${valueText(spec.series, spec.naive)}`, box.x + histW - 8, y(spec.naive) - 10, { font: `bold 20px ${SANS}`, color: "#e6e0c8", align: "right", max: 300 });
  // Spread's band.
  const bandX = col(0.67);
  ctx.fillStyle = "rgba(159,183,209,.45)";
  ctx.fillRect(bandX, y(spec.spread.high), 70, Math.max(3, y(spec.spread.low) - y(spec.spread.high)));
  text(ctx, "Spread", bandX + 35, box.y + box.h + 28, { font: `20px ${SANS}`, color: MUTED, align: "center", max: 110 });
  // The Player's range and median.
  if (spec.forecast) {
    const fx = col(0.8);
    ctx.fillStyle = GOLD;
    ctx.fillRect(fx, y(spec.forecast.high), 70, Math.max(3, y(spec.forecast.low) - y(spec.forecast.high)));
    ctx.fillStyle = "#120d06";
    ctx.fillRect(fx, y(spec.forecast.median) - 2, 70, 4);
    text(ctx, "Range", fx + 35, box.y + box.h + 28, { font: `20px ${SANS}`, color: MUTED, align: "center", max: 110 });
  }
  // The Print.
  if (spec.print !== null) {
    const px = col(0.93);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(px, y(spec.print), 13, 0, Math.PI * 2);
    ctx.fill();
    text(ctx, "Print", px, box.y + box.h + 28, { font: `bold 20px ${SANS}`, color: INK, align: "center", max: 110 });
  }
}

function drawQuestion(ctx, spec) {
  text(ctx, spec.title, MARGIN, 140, { font: `bold 52px ${SERIF}`, max: spec.stamp ? 1000 : CARD.w - 2 * MARGIN });
  text(ctx, `${spec.period} \u00b7 ${spec.released}`, MARGIN, 184, { font: `26px ${SANS}`, color: MUTED });
  drawChart(ctx, spec, { x: MARGIN, y: 230, w: 940, h: 470 });
  const rx = 1060;
  const rw = CARD.w - MARGIN - rx;
  if (spec.who) {
    text(ctx, spec.who.name, rx, 270, { font: `bold 34px ${SERIF}`, max: rw });
    text(ctx, [kindLine(spec.who), spec.who.title].filter(Boolean).join(" \u00b7 "), rx, 306, { font: `22px ${SANS}`, color: MUTED, max: rw });
    if (spec.who.excluded) pill(ctx, "Excluded", rx + rw, 262, "#e0786b");
  } else text(ctx, spec.big.label, rx, 270, { font: `bold 34px ${SERIF}`, max: rw });
  text(ctx, spec.big.text, rx, 410, { font: `bold 96px ${SERIF}`, color: SIGN_COLOR[spec.big.sign], max: rw });
  spec.lines.slice(0, 6).forEach((line, i) => text(ctx, line, rx, 470 + i * 40, { font: `26px ${SANS}`, max: rw }));
}

/** Draw `spec` on a 2d context of CARD.w by CARD.h. */
export function drawCard(ctx, spec) {
  frame(ctx, spec);
  if (spec.kind === "turn") drawTurn(ctx, spec);
  else drawQuestion(ctx, spec);
}

/** The card on a new canvas of `doc`, 1600 by 900. */
export function renderCard(spec, doc = document) {
  const canvas = doc.createElement("canvas");
  canvas.width = CARD.w;
  canvas.height = CARD.h;
  drawCard(canvas.getContext("2d"), spec);
  return canvas;
}
