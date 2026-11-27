import { HttpError, iso, now, readJson } from "./http.js";
import { readSession, requireSession } from "./session.js";

const maxNameLength = 40;
const reservedKeys = new Set(["naive", "spread", "mmf ensemble"]);
const deletedKeyPattern = /^deleted player\b/;

export function displayKey(name) {
  return name.normalize("NFKC").trim().toUpperCase().toLowerCase();
}

export function deletedName(playerId) {
  return `Deleted player ${playerId}`;
}

function parseName(body) {
  const name = typeof body?.display_name === "string" ? body.display_name.trim() : "";
  const key = displayKey(name);
  if (!key || [...name].length > maxNameLength || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) {
    throw new HttpError(422, "invalid_name");
  }
  if (reservedKeys.has(key) || deletedKeyPattern.test(key)) {
    throw new HttpError(409, "name_reserved");
  }
  return { name, key };
}

async function getSession(request, env) {
  const session = await readSession(request, env, now(request, env));
  if (!session) return Response.json({ player: null });
  if (!session.player) return Response.json({ player: null, signed_in: true });
  return Response.json({ player: session.player, has_saved_forecast: session.hasSavedForecast });
}

async function register(request, env) {
  const nowMs = now(request, env);
  const session = await requireSession(request, env, nowMs);
  if (session.player) throw new HttpError(409, "already_registered");
  const { name, key } = parseName(await readJson(request));
  const player = { id: crypto.randomUUID(), kind: "human", display_name: name };
  try {
    await env.DB.prepare(
      "INSERT INTO players (id, kind, display_name, display_key, github_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(player.id, player.kind, name, key, session.githubId, iso(nowMs))
      .run();
  } catch (error) {
    if (String(error.message).includes("players.display_key")) throw new HttpError(409, "name_taken");
    if (String(error.message).includes("players.github_id")) throw new HttpError(409, "already_registered");
    throw error;
  }
  return Response.json({ player, has_saved_forecast: false }, { status: 201 });
}

export const playerRoutes = {
  "GET /api/session": getSession,
  "POST /api/players": register,
};
