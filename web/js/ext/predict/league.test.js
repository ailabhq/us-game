import { test } from "node:test";
import assert from "node:assert/strict";
import { FILTER_NOTE, PAGE, leagueHtml, leagueRows, playerRowHtml } from "./league.js";

const X = "<img src=x onerror=window.__xss=1>";
const player = (id, rank, extra = {}) => ({
  id, name: `P${id}`, kind: "human", owner: null, operator_run: false, retired: false, points: 10, n: 40, standing: 0.25, provisional: false,
  rank, title: "Warlord", excluded: false, governs: [], golden_age: null, ...extra,
});
const league = (players) => ({
  through: "2026-W50",
  baselines: [{ id: "naive", name: "Naive", kind: "baseline", points: 0, n: 40, standing: 0 }, { id: "spread", name: "Spread", kind: "baseline", points: 120, n: 40, standing: 3 }],
  players, governors: {},
});
const rows = (html) => [...html.matchAll(/data-pr="league-row" data-id="([^"]+)" data-kind="([^"]+)"/g)].map((m) => [m[1], m[2]]);

test("the Humans and Agents filters keep each kind and nothing else, in League order", () => {
  const l = league([player("a", 1, { kind: "agent", owner: "Ada" }), player("b", 2), player("c", 3, { kind: "agent", owner: "Bea" }), player("d", 4)]);
  assert.deepEqual(rows(leagueHtml({ league: l, filter: "all" })).map((r) => r[0]), ["a", "b", "c", "d"]);
  assert.deepEqual(rows(leagueHtml({ league: l, filter: "human" })), [["b", "human"], ["d", "human"]]);
  assert.deepEqual(rows(leagueHtml({ league: l, filter: "agent" })), [["a", "agent"], ["c", "agent"]]);
  assert.equal(leagueRows(l, "agent").length, 2);
});

test("the table says what Humans means and the filter that is on is pressed", () => {
  const html = leagueHtml({ league: league([player("a", 1)]), filter: "human" });
  assert.ok(html.includes(FILTER_NOTE), "the note that says what Humans means is on the table");
  assert.match(html, /data-filter="human" aria-pressed="true"/);
  assert.match(html, /data-filter="all" aria-pressed="false"/);
});

test("the Baselines sit above the Players with Naive at 0, and only on the unfiltered table", () => {
  const all = leagueHtml({ league: league([player("a", 1)]), filter: "all" });
  assert.match(all, /data-pr="baseline" data-id="naive"[\s\S]*?Naive<\/b>[\s\S]*?<b>0 pts<\/b>/);
  assert.ok(all.indexOf('data-id="naive"') < all.indexOf('data-id="a"'));
  assert.equal(leagueHtml({ league: league([player("a", 1)]), filter: "human" }).includes('data-pr="baseline"'), false);
});

test("a provisional Player reads 'provisional · n/30', and a settled one does not", () => {
  const html = playerRowHtml(player("a", 5, { provisional: true, n: 12 }));
  assert.match(html, /provisional \u00b7 12\/30/);
  assert.equal(playerRowHtml(player("b", 6)).includes("provisional"), false);
});

test("an Agent shows its owner's display name and a human shows none", () => {
  assert.match(playerRowHtml(player("a", 1, { kind: "agent", owner: "Ada Lovelace" })), /owner Ada Lovelace/);
  assert.equal(playerRowHtml(player("b", 2)).includes("owner "), false);
  assert.match(playerRowHtml(player("c", 3, { kind: "agent", operator_run: true, owner: "operator" })), /operator-run/);
});

test("Title, Governor and Golden age come from the row, and an Excluded Player has no rank or Title", () => {
  const html = playerRowHtml(player("a", 1, { title: "King", governs: ["OH", "TX"], golden_age: { since: "2026-W40", turns: 4 } }), { stateName: (s) => ({ OH: "Ohio", TX: "Texas" })[s] });
  assert.match(html, /data-pr="title-chip">King</);
  assert.match(html, /Governor \u00b7 OH TX/);
  assert.match(html, /title="Ohio, Texas"/);
  assert.match(html, /Golden age \u00b7 4/);
  const out = playerRowHtml(player("b", 2, { excluded: true, title: "Prince", points: 90 }));
  assert.match(out, /data-excluded="1"/);
  assert.match(out, /data-pr="excluded"[^>]*>Excluded</);
  assert.equal(out.includes("title-chip"), false, "no Title");
  assert.match(out, /<span class="pr-rk">\u2013<\/span>/, "no rank");
  assert.match(out, /\+90 pts/, "the Points stay visible");
});

test("a name, an owner and a Governor state never become markup", () => {
  const html = playerRowHtml(player("a", 1, { name: X, kind: "agent", owner: X, governs: [X] }), { stateName: (s) => s });
  assert.equal(html.includes("<img"), false);
  assert.ok(html.includes("&lt;img src=x onerror=window.__xss=1&gt;"));
});

test("the table shows a page, offers the rest, and keeps the viewer's own row in reach", () => {
  const many = Array.from({ length: 60 }, (_, i) => player(`p${i}`, i + 1));
  const first = leagueHtml({ league: league(many), meId: "p50" });
  assert.equal(rows(first).length, PAGE + 1, "one page and the pinned own row");
  assert.match(first, /pr-me[^>]*data-pr="league-row" data-id="p50"/);
  assert.match(first, /data-pr="league-more">Show 25 more of 35</);
  const all = leagueHtml({ league: league(many), meId: "p50", shown: 60 });
  assert.equal(rows(all).length, 60);
  assert.equal(all.includes("league-more"), false);
  assert.equal((all.match(/pr-me/g) ?? []).length, 1, "the own row shows once");
});

test("an empty filter says so", () => {
  const said = (args) => /data-pr="league-empty">([^<]*)</.exec(leagueHtml(args))?.[1];
  const agents = said({ league: league([player("a", 1)]), filter: "agent" });
  const players = said({ league: league([]), filter: "all" });
  assert.ok(agents && players, "each empty list says so");
  assert.match(agents, /Agent/);
  assert.match(players, /Player/);
  assert.notEqual(agents, players, "and names who is missing");
});

test("Standing reads with its sign, a real minus and two decimals, so +0.5 is not 0.00 and a loss is not --", () => {
  const standing = (s) => playerRowHtml(player("a", 1, { standing: s })).match(/standing ([^<]*?) \u00b7/)[1];
  assert.equal(standing(0.5), "+0.50");
  assert.equal(standing(1.234), "+1.23");
  assert.equal(standing(-0.42), "\u22120.42");
  assert.equal(standing(0), "0.00");
  assert.equal(playerRowHtml(player("a", 1, { standing: -0.42 })).includes("--"), false);
});

test("a retired Player is marked, and an owner shows for a Player whose kind is agent and for no other", () => {
  assert.match(playerRowHtml(player("a", 1, { retired: true, kind: "agent", owner: "Ada" })), /<i class="pr-badge">retired<\/i>/);
  assert.equal(playerRowHtml(player("b", 2)).includes("retired"), false);
  const relabelled = playerRowHtml(player("c", 3, { kind: "human", owner: "Ada" }));
  assert.equal(relabelled.includes("pr-owner"), false, "a Player who is a human now shows no owner, whatever the file still holds");
  assert.match(playerRowHtml(player("d", 4, { kind: "agent", owner: null })), /owner unknown/);
});
