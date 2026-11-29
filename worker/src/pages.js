// Path links (#21, #24 item 18). `/t/<turn>`, `/t/<turn>/<question>`, `/r/<player>/<turn>` and `/r/<player>/<turn>/<question>`
// answer with the app's own index.html, so the app boots on the link, and with the page's preview text rewritten from
// the public score files. Only the text of og:title, og:description and the canonical link changes, and `<base href="/">`
// is added so the page's relative paths work under a path two or four segments deep. Crawlers never see a fragment, which
// is why these are paths and not hashes.
//
// Before the Lock a link carries no value and no sign of whether the sharer forecast: the preview names the Question or
// the Turn and its Lock. `/r/` does not exist before the Lock. A Print counts only once the Release time has passed, as
// the app shows it, so a preview never reads a Print early.
import { etLabel, normalizeTurn, periodLabel } from "../../web/js/ext/predict/data.js";
import { pointsText, resultLine, shownName, valueText } from "../../web/js/ext/predict/results.js";
import { HttpError, now } from "./http.js";
import { turnPattern } from "./util.js";

const PLAYER = /^[0-9A-Za-z_-]{1,64}$/;
const QUESTION = /^[A-Za-z0-9._-]+\/\d{4}-\d{2}(-\d{2})?$/;
const ROOT = "/data/game/";
const MAX_TEXT = 200;

/** The link's parts, or null for a path that is not one of the four forms. */
export function parseLink(pathname) {
  let parts;
  try {
    parts = pathname.split("/").slice(1).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (parts.at(-1) === "") parts.pop();
  const [kind, ...rest] = parts;
  const link = kind === "t" ? { kind, turn: rest[0], rest: rest.slice(1) } : kind === "r" ? { kind, player: rest[0], turn: rest[1], rest: rest.slice(2) } : null;
  if (!link || !turnPattern.test(link.turn ?? "") || (link.kind === "r" && !PLAYER.test(link.player ?? ""))) return null;
  const question = link.rest.join("/");
  if (link.rest.length && !QUESTION.test(question)) return null;
  return { kind: link.kind, turn: link.turn, player: link.player ?? null, question: link.rest.length ? question : null };
}

async function readJson(env, request, path) {
  const res = await env.ASSETS.fetch(new Request(new URL(ROOT + path, request.url)));
  if (!res.ok) {
    await res.body?.cancel();
    return null;
  }
  try {
    return await res.json();
  } catch {
    return null; // a host that answers a missing file with its own page
  }
}

/** At most MAX_TEXT UTF-16 units, cut between code points: half a surrogate pair makes `setAttribute` throw mid-stream. */
function clip(s) {
  if (s.length <= MAX_TEXT) return s;
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > MAX_TEXT - 1) break;
    out += ch;
  }
  return `${out}\u2026`;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What the Player's name reads as at the start of a preview: a deleted account is an anonymous Player (results.js `shownName`). */
const nameOf = (row) => (shownName(row.name) === row.name ? row.name : "An anonymous Player");

/** The Questions of the packet that have landed at `at`, as {q, row}: settled in scores.json and past their Release. */
function landedOf(model, scores, at) {
  const rows = new Map((scores?.questions ?? []).map((r) => [r.id, r]));
  return model.questions.map((q) => ({ q, row: rows.get(q.id) ?? null })).filter(({ q, row }) => row?.status === "settled" && at >= q.release.at);
}

/** A Void Question reads as the app reads it, at once and whatever its Release time; null for any other Question. */
function voidLine(scores, question) {
  const row = (scores?.questions ?? []).find((r) => r.id === question.id);
  if (row?.status !== "void") return null;
  const line = resultLine({ status: "void", reason: row.void });
  return line.endsWith(".") ? line : `${line}.`;
}

function questionLine(c) {
  const { q, row } = c;
  return `Print ${valueText(q.series, row.print)} \u00b7 Naive ${valueText(q.series, row.naive.value)} \u00b7 Spread ${valueText(q.series, row.spread.low)} to ${valueText(q.series, row.spread.high)}`;
}

/** The preview of a link before the Lock: the Turn or the Question, and when it locks. Nothing a Player entered. */
function beforeLock({ model, turn, question }) {
  const lock = etLabel(model.lockAt);
  return {
    title: question ? `${question.title}, ${periodLabel(question.period)} \u00b7 Turn ${turn}` : `Turn ${turn} \u00b7 forecast ${model.questions.length} U.S. numbers`,
    description: `Locks ${lock}. Give a low, a median and a high for each Question, then see how you score against Naive and Spread once the Releases print.`,
  };
}

function afterLockTurn({ model, scores, league, turn, at }) {
  const total = model.questions.length;
  const done = landedOf(model, scores, at);
  const top = [...Object.entries(scores?.players ?? {})]
    .filter(([id, p]) => Object.keys(p.forecasts).length && !league.byId.get(id)?.excluded)
    .map(([id, p]) => ({ id, points: done.reduce((n, { q }) => n + (p.forecasts[q.id]?.points ?? 0), 0) }))
    .sort((a, b) => b.points - a.points || a.id.localeCompare(b.id))[0];
  const row = top && league.byId.get(top.id);
  return {
    title: `Release week \u00b7 Turn ${turn}`,
    description: `${done.length} of ${total} settled.${row && done.length ? ` Top Player ${nameOf(row)} ${pointsText(top.points)}.` : ""} Forecast the next Turn before it locks.`,
  };
}

function afterLockQuestion({ model, scores, turn, question, at }) {
  const hit = landedOf(model, scores, at).find((c) => c.q.id === question.id);
  return {
    title: `${question.title}, ${periodLabel(question.period)} \u00b7 Turn ${turn}`,
    description: voidLine(scores, question) ?? (hit ? `${questionLine(hit)}.` : `The Print is due ${etLabel(question.release.at)}.`),
  };
}

function playerTurn({ model, scores, league, turn, player, at }) {
  const row = league.byId.get(player);
  const mine = scores.players[player];
  const done = landedOf(model, scores, at);
  const played = done.filter(({ q }) => mine.forecasts[q.id]);
  const points = played.reduce((n, { q }) => n + mine.forecasts[q.id].points, 0);
  const caught = played.filter(({ q, row: r }) => mine.forecasts[q.id].low <= r.print && r.print <= mine.forecasts[q.id].high).length;
  const name = row ? nameOf(row) : "A Player";
  const chip = row?.excluded ? "excluded" : row?.title ?? null;
  const voided = (scores.questions ?? []).filter((r) => r.status === "void").length;
  const who = row?.kind === "agent" && row.owner ? `Agent of ${shownName(row.owner)}. ` : "";
  return {
    title: done.length ? `${name} ${pointsText(points)} on Turn ${turn}${chip ? ` \u00b7 ${chip}` : ""}` : `${name} \u00b7 Turn ${turn}`,
    description: `${who}${done.length} of ${model.questions.length} settled${voided ? ` \u00b7 ${voided} void` : ""}${played.length ? ` \u00b7 ranges caught ${caught} of ${played.length}` : ""}. Forecast the next Turn before it locks.`,
  };
}

function playerQuestion({ model, scores, league, turn, player, question, at }) {
  const row = league.byId.get(player);
  const entry = scores.players[player].forecasts[question.id];
  const hit = landedOf(model, scores, at).find((c) => c.q.id === question.id);
  const name = row ? nameOf(row) : "A Player";
  const what = `${question.title}, ${periodLabel(question.period)}`;
  if (!hit) return { title: `${name} on ${what} \u00b7 Turn ${turn}`, description: voidLine(scores, question) ?? `The Print is due ${etLabel(question.release.at)}.` };
  const caught = entry && entry.low <= hit.row.print && hit.row.print <= entry.high;
  const result = entry ? `${pointsText(entry.points)}, ${caught ? "range caught the Print" : "range missed the Print"}` : "skipped, counted as Naive";
  return { title: `${name} ${entry ? pointsText(entry.points) : "0 pts"} on ${what}`, description: `${result}. ${questionLine(hit)}.` };
}

function leagueOf(league) {
  const rows = Array.isArray(league?.players) ? league.players : [];
  return { byId: new Map(rows.map((r) => [r.id, r])) };
}

/**
 * The preview of a link, or a refusal. `files` is {packet, scores, league}, `at` the clock in ms. A `/r/` link before the
 * Lock, one for a Player the Turn's scores do not list, and a Question the Turn does not hold, throw HttpError 404.
 */
export function preview(link, files, at) {
  const model = normalizeTurn(files.packet);
  const slate = model.questions.filter((q) => !files.packet.questions.find((r) => r.id === q.id)?.moved_to);
  const question = link.question ? slate.find((q) => q.id === link.question) : null;
  if (link.question && !question) throw new HttpError(404, "not_found");
  const locked = at >= model.lockAt;
  const league = leagueOf(files.league);
  const scored = locked && files.scores;
  const shared = { model: { ...model, questions: slate }, scores: scored ? files.scores : null, league, turn: link.turn, question, at };
  if (link.kind === "r") {
    if (!locked || !scored || !Object.hasOwn(files.scores.players ?? {}, link.player)) throw new HttpError(404, "not_found");
    return link.question ? playerQuestion({ ...shared, player: link.player }) : playerTurn({ ...shared, player: link.player });
  }
  if (!locked) return beforeLock(shared);
  return link.question ? afterLockQuestion(shared) : afterLockTurn(shared);
}

function rewrite(shell, request, text) {
  const url = new URL(request.url);
  const canonical = `${url.origin}${url.pathname}`;
  const content = (value) => ({ element: (el) => void (value !== null && el.setAttribute("content", value)) });
  const rewriter = new HTMLRewriter()
    .on("head", { element: (el) => void el.prepend('<base href="/">', { html: true }) })
    .on('link[rel="canonical"]', { element: (el) => void el.setAttribute("href", canonical) })
    .on('meta[property="og:url"]', content(canonical));
  if (text) {
    for (const selector of ['meta[property="og:title"]', 'meta[name="twitter:title"]']) rewriter.on(selector, content(clip(text.title)));
    for (const selector of ['meta[property="og:description"]', 'meta[name="twitter:description"]']) rewriter.on(selector, content(clip(text.description)));
  }
  const out = new Response(shell.body, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
  return rewriter.transform(out);
}

/** The app's page for a path link. A path that is not a link, an unknown Turn or Question, and `/r/` before the Lock answer 404. */
export async function servePage(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(404, "not_found");
  const link = parseLink(new URL(request.url).pathname);
  if (!link) throw new HttpError(404, "not_found");
  const at = now(request, env);
  const [packet, shell] = await Promise.all([
    readJson(env, request, `turns/${link.turn}/packet.json`),
    env.ASSETS.fetch(new Request(new URL("/", request.url))),
  ]);
  if (!packet || !shell.ok) throw new HttpError(404, "not_found");
  const files = { packet, scores: null, league: null };
  if (at >= Date.parse(packet.lock_at)) {
    const names = link.kind === "r" || link.question === null;
    [files.scores, files.league] = await Promise.all([readJson(env, request, `turns/${link.turn}/scores.json`), names ? readJson(env, request, "league.json") : null]);
  }
  let text = null;
  try {
    text = preview(link, files, at);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.warn("pages: the preview text could not be read", error);
  }
  return rewrite(shell, request, text);
}
