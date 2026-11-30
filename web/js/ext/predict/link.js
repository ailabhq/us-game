// The grammar of a path link: `/t/<turn>`, `/t/<turn>/<question>`, `/r/<player>/<turn>` and `/r/<player>/<turn>/<question>`.
// This is the one place it is written. The app reads the address with `parseRoute` (routes.js), the Worker reads the
// request path with it (worker/src/pages.js), and share.js builds links with `linkPath`. It imports nothing, so the
// Worker can load it.

const TURN = /^\d{4}-W\d{2}$/;
const PLAYER = /^[0-9A-Za-z_-]{1,64}$/;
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
  if (!TURN.test(turn ?? "") || (kind === "r" && !PLAYER.test(player ?? ""))) return null;
  const question = tail.length ? tail.join("/") : null;
  if (question !== null && !QUESTION.test(question)) return null;
  return { kind, turn, player, question };
}

/** The path of a link to a Turn, or a Question of it; with `player`, to that Player's results. */
export function linkPath({ turn, player = null, question = null }) {
  const q = question === null ? "" : `/${question.split("/").map(encodeURIComponent).join("/")}`;
  return player === null ? `/t/${turn}${q}` : `/r/${encodeURIComponent(player)}/${turn}${q}`;
}
