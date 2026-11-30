// The path grammar of a link, written once. Path links (#21) are `/t/<turn>`, `/t/<turn>/<question>`, `/r/<player>/<turn>`
// and `/r/<player>/<turn>/<question>`. The browser reads them (routes.js) and builds them (share.js), and the Worker
// answers them (worker/src/pages.js) and checks a Turn id in its API (worker/src/forecasts.js, ops.js), all with the
// patterns and functions here. The pipeline writes Turn and Player ids in Python (game/clock.py, game/players.py), so
// tests/test_js_parity.py runs `TURN_ID` and the player segment of `parseRoute` against them. This module imports nothing, so the Worker can
// bundle it.

export const TURN_ID = /^\d{4}-W\d{2}$/;
const PLAYER_ID = /^[0-9A-Za-z_-]{1,64}$/;
const QUESTION = /^[A-Za-z0-9._-]+\/\d{4}-\d{2}(-\d{2})?$/;

/** The route a path names, {kind: "t" | "r", turn, player, question}, or null for any other path. */
export function parseRoute(pathname) {
  let parts;
  try {
    parts = String(pathname ?? "").split("/").slice(1).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (parts.at(-1) === "") parts.pop();
  const [kind, ...rest] = parts;
  if (kind !== "t" && kind !== "r") return null;
  const player = kind === "r" ? rest.shift() : null;
  const [turn, ...tail] = rest;
  if (!TURN_ID.test(turn ?? "") || (kind === "r" && !PLAYER_ID.test(player ?? ""))) return null;
  const question = tail.length ? tail.join("/") : null;
  if (question !== null && !QUESTION.test(question)) return null;
  return { kind, turn, player, question };
}

/** The path of a link to a Turn, or a Question of it; with `player`, to that Player's results. */
export function linkPath({ turn, player = null, question = null }) {
  const q = question === null ? "" : `/${question.split("/").map(encodeURIComponent).join("/")}`;
  return player === null ? `/t/${turn}${q}` : `/r/${encodeURIComponent(player)}/${turn}${q}`;
}
