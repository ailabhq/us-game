import { githubIdHash } from "./auth.js";
import { HttpError, iso, now, readJson } from "./http.js";
import { bearerToken, readAgent, readSession, requireSession } from "./session.js";
import { uniqueViolation } from "./util.js";

const maxNameLength = 40;
const baselineKeys = new Set(["naive", "spread"]);
const operatorKeys = new Set(["polloi ensemble"]);
const deletedKeyPrefix = "deleted player";
const hiddenCharacters = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]/u;
const emojiJoiners =
  /(?<=\p{Extended_Pictographic})\u{FE0F}|\u{FE0F}(?=\u{20E3})|(?<=\p{Extended_Pictographic}[\u{FE0F}\p{Emoji_Modifier}]?)\u{200D}(?=\p{Extended_Pictographic})/gu;

function collapseSpaces(text) {
  return text.replace(/[^\S\u{FEFF}]+/gu, " ").replace(/^ | $/g, "");
}

export function displayKey(name) {
  return collapseSpaces(name.normalize("NFKC").replace(/[\u{FE0E}\u{FE0F}]/gu, ""))
    .toUpperCase()
    .toLowerCase();
}

export function deletedName(playerId) {
  return `Deleted player ${playerId}`;
}

export function parseName(raw, { operator = false } = {}) {
  const name = typeof raw === "string" ? collapseSpaces(raw) : "";
  const key = displayKey(name);
  if (!key || [...name].length > maxNameLength || hiddenCharacters.test(name.replace(emojiJoiners, ""))) {
    throw new HttpError(422, "invalid_name");
  }
  if (baselineKeys.has(key) || key.startsWith(deletedKeyPrefix) || (operatorKeys.has(key) && !operator)) {
    throw new HttpError(409, "name_reserved");
  }
  return { name, key };
}

async function getSession(request, env) {
  const token = bearerToken(request);
  if (token) {
    const agent = await readAgent(env, token);
    return Response.json({ player: agent.player, has_saved_forecast: agent.hasSavedForecast });
  }
  const session = await readSession(request, env, now(request, env));
  if (!session) return Response.json({ player: null });
  if (!session.player) return Response.json({ player: null, signed_in: true });
  return Response.json({ player: session.player, has_saved_forecast: session.hasSavedForecast });
}

async function register(request, env) {
  const nowMs = now(request, env);
  const session = await requireSession(request, env, nowMs);
  if (session.player) throw new HttpError(409, "already_registered");
  const { name, key } = parseName((await readJson(request))?.display_name);
  const player = { id: crypto.randomUUID(), kind: "human", display_name: name };
  let inserted;
  try {
    inserted = await env.DB.prepare(
      `INSERT INTO players (id, kind, display_name, display_key, github_id, created_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM deleted_github_ids WHERE github_id_hash = ?)`,
    )
      .bind(player.id, player.kind, name, key, session.githubId, iso(nowMs), await githubIdHash(env, session.githubId))
      .run();
  } catch (error) {
    if (uniqueViolation(error, "players.display_key")) throw new HttpError(409, "name_taken");
    if (uniqueViolation(error, "players.github_id")) throw new HttpError(409, "already_registered");
    throw error;
  }
  if (inserted.meta.changes === 0) throw new HttpError(403, "account_deleted");
  return Response.json({ player, has_saved_forecast: false }, { status: 201 });
}

export const playerRoutes = {
  "GET /api/session": getSession,
  "POST /api/players": register,
};
