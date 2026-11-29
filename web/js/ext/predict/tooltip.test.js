import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { showCellTooltip } from "../../ui/tooltip.js";
import { createDocument } from "./testkit.js";
import { governorsLens, TOP } from "./lenses.js";

const GLOBALS = ["document", "window"];
const real = new Map(GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
afterEach(() => {
  for (const [k, descriptor] of real) {
    if (descriptor) Object.defineProperty(globalThis, k, descriptor);
    else delete globalThis[k];
  }
});
const set = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });

const X = "AgentX <img src=x onerror=__xss=1>";

/** One cell per state, every cell inside a state. */
function mapOf(n) {
  const codes = Array.from({ length: n }, (_, i) => `S${i}`);
  const app = {
    w: { grid: { size: n }, raw: { owner: codes.map((_, i) => i), states: codes.map((c) => ({ abbr: c, name: `State ${c}` })) } },
  };
  const w = {
    raw: { elev: new Array(n).fill(10), owner: app.w.raw.owner, county: new Array(n).fill(-1), counties: [], states: app.w.raw.states },
    cityByCell: new Map(), water: new Array(n).fill(0), cover: new Array(n).fill(0), relief: new Array(n).fill(0),
    tables: { water: [], cover: [], relief: [] }, resources: null,
  };
  return { app, w, codes };
}

/** The tooltip's element after the map hovers cell `i` under `lens`. */
function hover(w, i, lens) {
  const doc = createDocument();
  const tip = doc.createElement("div");
  doc.body.appendChild(tip);
  set("document", { getElementById: (id) => (id === "tooltip" ? tip : null) });
  set("window", { innerWidth: 1200, innerHeight: 800 });
  showCellTooltip(10, 10, w, i, lens, false);
  return tip;
}

/** A League where every Player governs one state, so the Player of rank TOP + 1 is in Other. */
function leagueOf(codes, names = {}) {
  return {
    through: "2026-W49",
    players: codes.map((c, k) => ({ id: `p${k}`, name: names[k] ?? `Player ${k}`, kind: k === 0 ? "agent" : "human", rank: k + 1 })),
    governors: Object.fromEntries(codes.map((c, k) => [c, { player: `p${k}`, n: 5, standing: 1 }])),
  };
}

test("a Governor's name is text in the map hover, whichever lens shows it", () => {
  const { app, w, codes } = mapOf(TOP + 1);
  const lens = governorsLens(app, leagueOf(codes, { 0: X }));
  const tip = hover(w, 0, lens);
  assert.equal(tip.querySelectorAll("img").length, 0, "a name never becomes an element");
  assert.match(tip.textContent, /Governors: AgentX <img src=x onerror=__xss=1> \(Agent\)/, "the characters are there, as text");
  const plain = hover(w, 0, { id: "x", name: "X", format: "category", values: [0], categories: [{ name: X }] });
  assert.equal(plain.querySelectorAll("img").length, 0, "the hover escapes a category name from any lens, with no cellLabel");
  const number = hover(w, 0, { id: "n", name: "N", format: "int", unit: "<img src=x onerror=__xss=1>", values: [3] });
  assert.equal(number.querySelectorAll("img").length, 0, "and a unit");
});

test("the hover names the state's own Governor, even one the legend files under Other", () => {
  const { app, w, codes } = mapOf(TOP + 1);
  const lens = governorsLens(app, leagueOf(codes, { [TOP]: X }));
  assert.equal(lens.categories.at(-1).name, "Other Governors");
  assert.equal(lens.values[TOP], TOP, "the 13th Governor's state takes the Other colour");
  const tip = hover(w, TOP, lens);
  assert.equal(tip.querySelectorAll("img").length, 0);
  assert.ok(tip.textContent.includes(`Governors: ${X}`), "the hover says who governs it, not Other Governors");
  assert.ok(!tip.textContent.includes("Other Governors"));
  assert.ok(hover(w, 1, lens).textContent.includes("Governors: Player 1"), "and a top Governor by name");
});

test("a state nobody governs, or a Governor the filter hides, reads no data", () => {
  const { app, w, codes } = mapOf(3);
  const league = leagueOf(codes.slice(0, 2));
  assert.ok(hover(w, 2, governorsLens(app, league)).textContent.includes("Governors: no data"));
  assert.ok(hover(w, 0, governorsLens(app, league, "human")).textContent.includes("Governors: no data"), "p0 is the Agent");
});
