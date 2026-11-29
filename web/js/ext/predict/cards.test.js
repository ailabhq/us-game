import { test } from "node:test";
import assert from "node:assert/strict";
import { CAPTION_H, IMG_H, IMG_W } from "../../app/share.js";
import { CARD, SCENARIO_STAMP, cardText, drawCard, questionCardSpec, renderCard, scenarioCardSpec, turnCardSpec } from "./cards.js";
import { AFTER_PRINT, BEFORE_PRINT, WEEK_PLAYER as P, weekFiles } from "./testkit.js";
import { buildWeek } from "./week.js";

const BOSTON = "EIA-BOSTON/2026-12-07";
const OHIO = "EIA-OH/2026-12-07";
const ARKANSAS = "DOL-AR/2026-12-05";

const weekFor = (meId, files = weekFiles()) => buildWeek({ files, meId, now: AFTER_PRINT });

/** A 2d context that records what is drawn: every text with its place, every rectangle, and every method named. */
function recorder() {
  const log = { texts: [], rects: [], calls: new Set(), arcs: 0 };
  const props = {};
  const ctx = new Proxy({}, {
    get(_t, key) {
      if (key === "fillText") return (s, x, y) => (log.calls.add(key), log.texts.push({ s, x, y, align: props.textAlign, fill: props.fillStyle }));
      if (key === "measureText") return (s) => ({ width: String(s).length * 12 });
      if (key === "createLinearGradient") return () => ({ addColorStop() {} });
      if (key === "fillRect") return (x, y, w, h) => (log.calls.add(key), log.rects.push({ x, y, w, h, fill: props.fillStyle }));
      if (key === "arc") return () => (log.calls.add(key), (log.arcs += 1));
      if (key in props) return props[key];
      return () => log.calls.add(key);
    },
    set(_t, key, value) {
      props[key] = value;
      return true;
    },
  });
  return { ctx, log, texts: () => log.texts.map((t) => t.s) };
}

const draw = (spec) => {
  const r = recorder();
  drawCard(r.ctx, spec);
  return r;
};

test("a card is 1600 by 900 with the caption strip of the map's share image", () => {
  assert.deepEqual([CARD.w, CARD.h, CARD.caption], [IMG_W, IMG_H, CAPTION_H]);
  assert.deepEqual([CARD.w, CARD.h], [1600, 900]);
  const canvases = [];
  const doc = { createElement: () => { const c = { getContext: () => recorder().ctx }; canvases.push(c); return c; } };
  const canvas = renderCard(turnCardSpec(weekFor(P.ada), P.ada), doc);
  assert.equal(canvas, canvases[0]);
  assert.deepEqual([canvas.width, canvas.height], [1600, 900]);
  const { log } = draw(turnCardSpec(weekFor(P.ada), P.ada));
  assert.ok(log.rects.some((r) => r.x === 0 && r.y === IMG_H - CAPTION_H && r.w === IMG_W && r.h === CAPTION_H), "the caption strip is the last CAPTION_H rows");
});

test("a Turn card reads +N pts and n of M settled, with one bar a Question and the Title", () => {
  const spec = turnCardSpec(weekFor(P.ada), P.ada);
  assert.equal(spec.headPoints, "+26 pts", "25.5 rounds away from zero, as the sheet's summary does");
  assert.equal(spec.settled, "2 of 3 settled");
  assert.equal(cardText(spec), "Ada. +26 pts \u00b7 2 of 3 settled. Human. Golden age \u00b7 3 Turns");
  assert.deepEqual(spec.bars.map((b) => [b.label, b.state, b.points]), [["Boston", "landed", -14.5], ["Ohio", "landed", 40], ["Arkansas", "pending", null]]);
  assert.equal(spec.who.title, "Warlord");
  const { texts } = draw(spec);
  assert.ok(texts().includes("+26 pts \u00b7 "), "the Points lead the line");
  assert.ok(texts().includes("2 of 3 settled"), "and the count follows it in the same line");
  assert.ok(texts().includes("Ada") && texts().includes("Warlord") && texts().includes("Golden age \u00b7 3 Turns"));
  assert.ok(texts().includes("due"), "a Question whose Print is due is an empty bar");
  assert.equal(texts().filter((s) => s.startsWith("Scenario")).length, 0, "a Turn card is never stamped as practice");
});

test("Points above zero are green and below zero are red, on the bars and in the headline", () => {
  const RED = "#f29b8f";
  const GREEN = "#8fd694";
  const ada = draw(turnCardSpec(weekFor(P.ada), P.ada));
  const bars = ada.log.rects.filter((r) => r.fill === RED || r.fill === GREEN);
  assert.deepEqual(bars.map((r) => r.fill), [RED, GREEN], "Boston's -15 is red and Ohio's +40 is green, in the Questions' order");
  assert.ok(bars[0].y > bars[1].y, "and the red one hangs below the zero line while the green one stands above it");
  assert.equal(ada.log.texts.find((t) => t.s === "+26 pts \u00b7 ").fill, GREEN);
  const bea = draw(turnCardSpec(weekFor(P.bea), P.bea));
  assert.equal(bea.log.texts.find((t) => t.s === "\u221210 pts \u00b7 ").fill, RED);
});

test("a Void Question is marked void on the card and in the count", () => {
  const files = weekFiles();
  files.scores.questions[1] = { ...files.scores.questions[1], status: "void", print: undefined, void: "Release cancelled" };
  const spec = turnCardSpec(weekFor(P.ada, files), P.ada);
  assert.equal(spec.voided, 1);
  assert.deepEqual(spec.bars.map((b) => b.state), ["landed", "void", "pending"]);
  assert.equal(spec.headPoints, "\u221215 pts", "a Void Question carries no Points");
  const { texts } = draw(spec);
  assert.ok(texts().includes("void"), "the bar says void");
  assert.ok(texts().includes("1 of 3 settled \u00b7 1 void"));
});

test("a Question card whose Print is not in yet carries no Print, whatever the model holds", () => {
  const week = buildWeek({ files: weekFiles(), meId: P.ada, now: BEFORE_PRINT });
  const c = week.questions.find((x) => x.q.id === BOSTON);
  assert.equal(c.status, "pending");
  c.print = 3.5;
  const spec = questionCardSpec(week, BOSTON, P.ada);
  assert.equal(spec.print, null);
  const seen = draw(spec).texts().join("|");
  assert.ok(!seen.includes("3.500") && !seen.includes("Print $"), "no Print is drawn");
  assert.ok(seen.includes("pending"), "the Points read pending");
});

test("a Turn card for a visitor with no Player reads the Baselines", () => {
  const spec = turnCardSpec(weekFor(null), null);
  assert.equal(spec.headPoints, null);
  assert.equal(spec.sub, "Spread +100 pts \u00b7 Naive 0 pts");
  assert.deepEqual(spec.bars.map((b) => b.points), [50, 50, null]);
  const { texts } = draw(spec);
  assert.ok(texts().includes("2 of 3 settled"));
  assert.ok(texts().includes("Turn 2026-W50"));
});

test("an Agent's card shows its owner and a skipped Question counts as zero", () => {
  const spec = turnCardSpec(weekFor(P.bot), P.bot);
  assert.equal(spec.who.kind, "agent");
  assert.equal(spec.sub, "Agent of Ada");
  assert.equal(spec.headPoints, "+60 pts");
  assert.deepEqual(spec.bars.map((b) => b.points), [60, 0, null]);
  assert.ok(draw(spec).texts().includes("Agent of Ada"));
});

test("a deleted account is an anonymous Player, and so is a deleted owner", () => {
  const files = weekFiles();
  files.league.players.find((p) => p.id === P.ada).name = "Deleted player 11111111-aaaa";
  files.league.players.find((p) => p.id === P.bot).owner = "Deleted player 11111111-aaaa";
  const week = weekFor(P.ada, files);
  assert.equal(turnCardSpec(week, P.ada).who.name, "anonymous Player");
  assert.match(turnCardSpec(week, P.bot).sub, /Agent.*anonymous Player/);
  assert.equal(questionCardSpec(week, BOSTON, P.ada).who.name, "anonymous Player");
  const seen = draw(turnCardSpec(week, P.ada)).texts().join("|");
  assert.ok(!seen.includes("Deleted player"), "the account's own name is not drawn");
  assert.ok(!seen.includes("11111111"), "nor its id");
});

test("an Excluded Player is marked on both cards and carries no Title", () => {
  const files = weekFiles();
  files.league.players.find((p) => p.id === P.bea).excluded = true;
  const week = weekFor(P.bea, files);
  const turn = turnCardSpec(week, P.bea);
  assert.equal(turn.who.excluded, true);
  assert.equal(turn.who.title, null, "an Excluded Player holds no Title");
  assert.ok(draw(turn).texts().includes("Excluded"));
  assert.ok(draw(questionCardSpec(week, OHIO, P.bea)).texts().includes("Excluded"));
  assert.ok(!draw(turnCardSpec(weekFor(P.ada), P.ada)).texts().includes("Excluded"));
});

test("a Player's name is drawn as text, never as markup, and is stripped of control and bidi characters", () => {
  const files = weekFiles();
  files.league.players.find((p) => p.id === P.ada).name = "<img src=x onerror=window.__xss=1>\u202e\u0007 \u2066x";
  const spec = turnCardSpec(weekFor(P.ada, files), P.ada);
  assert.equal(spec.who.name, "<img src=x onerror=window.__xss=1>    x", "each unsafe character becomes a space");
  assert.ok(draw(spec).texts().includes(spec.who.name));
  const long = weekFiles();
  long.league.players.find((p) => p.id === P.ada).name = "W".repeat(5000);
  const drawn = draw(turnCardSpec(weekFor(P.ada, long), P.ada)).texts();
  assert.ok(drawn.every((s) => s.length < 400), "a long name is cut to fit, not drawn across the card");
});

test("a Question card holds the range, the Print, the Naive mark and the Points", () => {
  const week = weekFor(P.ada);
  const boston = questionCardSpec(week, BOSTON, P.ada);
  assert.equal(boston.big.text, "\u221215 pts");
  assert.equal(boston.big.sign, 0);
  assert.deepEqual(boston.lines, ["Print $3.000", "Naive $3.100 \u00b7 Score $0.200", "Range 2.900\u20133.100 caught it", "Score $0.013"]);
  assert.deepEqual(boston.forecast, { low: 2.9, median: 3, high: 3.1 });
  const first = draw(boston);
  assert.ok(first.texts().includes("Naive $3.100"), "the Naive mark is labelled");
  assert.ok(first.texts().includes("Print") && first.texts().includes("Range") && first.texts().includes("Spread"));
  assert.ok(first.texts().includes("\u221215 pts"));
  assert.equal(first.log.arcs, 1, "the Print is one dot");
  const ohio = questionCardSpec(week, OHIO, P.ada);
  assert.equal(ohio.big.text, "+40 pts");
  assert.ok(ohio.lines.includes("Range 3.500\u20133.700 missed it"));
  assert.ok(draw(ohio).texts().includes("+40 pts"));
});

test("a Question card for a link no Player owns reads the Spread, and a skipped one says so", () => {
  const week = weekFor(null);
  const spectator = questionCardSpec(week, BOSTON, null);
  assert.equal(spectator.forecast, null);
  assert.equal(spectator.big.label, "Spread");
  assert.equal(spectator.big.text, "+50 pts");
  assert.ok(spectator.lines.some((l) => l.startsWith("Spread 3.000\u20133.250")));
  assert.ok(!draw(spectator).texts().includes("Range"), "there is no range of a Player to draw");
  const skipped = questionCardSpec(weekFor(P.bot), OHIO, P.bot);
  assert.equal(skipped.big.text, "0 pts");
  assert.ok(skipped.lines.some((l) => /Skipped/.test(l) && /Naive/.test(l)), "a skip is said, and counted as Naive");
});

test("a Question card of a Print that has not arrived shows no Print, and a Void one says why", () => {
  const week = weekFor(P.bea);
  const pending = questionCardSpec(week, ARKANSAS, P.bea);
  assert.equal(pending.big.text, "pending");
  assert.equal(pending.print, null);
  assert.equal(draw(pending).log.arcs, 0, "no Print dot is drawn");
  assert.match(pending.lines[0], /\d{2}:\d{2} ET/, "the line gives the Release time");
  const files = weekFiles();
  files.scores.questions[0] = { ...files.scores.questions[0], status: "void", void: "Release cancelled" };
  const voided = questionCardSpec(weekFor(P.ada, files), BOSTON, P.ada);
  assert.deepEqual([voided.big.text, voided.lines[0]], ["void", "Release cancelled"]);
  assert.equal(questionCardSpec(week, "NOPE/2026-01", P.bea), null);
});

test("a Scenario's card is stamped as practice and a Turn's is not", () => {
  const result = {
    total: 120.4, spreadTotal: 50,
    cards: [{ q: { placeName: "Ohio" }, yours: { points: 60.2 } }, { q: { placeName: "Boston metro" }, yours: { points: 60.2 } }],
  };
  const spec = scenarioCardSpec({ title: "Warm-up 2019", result });
  assert.equal(spec.stamp, SCENARIO_STAMP);
  assert.equal(SCENARIO_STAMP, "Scenario \u00b7 practice");
  assert.equal(spec.headPoints, "+120 pts");
  assert.equal(spec.settled, "2 of 2 settled");
  assert.deepEqual(spec.bars.map((b) => b.label), ["Ohio", "Boston"]);
  const { texts } = draw(spec);
  assert.ok(texts().includes("Scenario \u00b7 practice"), "the stamp is drawn");
  assert.ok(texts().includes("Warm-up 2019"));
  assert.equal(turnCardSpec(weekFor(P.ada), P.ada).stamp, null);
});

test("a card draws with lines and text only: no image, no font file, nothing outside 1600 by 900", () => {
  const specs = [
    turnCardSpec(weekFor(P.ada), P.ada), turnCardSpec(weekFor(null), null), questionCardSpec(weekFor(P.ada), BOSTON, P.ada),
    questionCardSpec(weekFor(null), OHIO, null), scenarioCardSpec({ title: "x", result: { total: 1, spreadTotal: 1, cards: [{ q: { placeName: "A" }, yours: { points: 1 } }] } }),
  ];
  for (const spec of specs) {
    const { log } = draw(spec);
    for (const call of ["drawImage", "putImageData", "createPattern"]) assert.ok(!log.calls.has(call), `${call} is not used`);
    for (const t of log.texts) assert.ok(t.x >= 0 && t.x <= IMG_W && t.y >= 0 && t.y <= IMG_H, `"${t.s}" sits on the card`);
    assert.ok(log.texts.length > 5);
  }
});
