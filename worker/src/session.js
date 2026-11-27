import { githubIdHash } from "./auth.js";
import { HttpError, cookies, iso, sessionCookieName, setCookie } from "./http.js";

const sessionMaxAge = 30 * 86400;

const encoder = new TextEncoder();

export function base64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function randomToken(byteLength) {
  return base64url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export function hex(bytes) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256(text) {
  return crypto.subtle.digest("SHA-256", encoder.encode(text));
}

export async function startSession(env, githubId, nowMs) {
  const token = randomToken(32);
  const [, inserted] = await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE github_id = ? AND expires_at <= ?").bind(githubId, iso(nowMs)),
    env.DB.prepare(
      `INSERT INTO sessions (token_sha256, github_id, created_at, expires_at)
       SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM deleted_github_ids WHERE github_id_hash = ?)`,
    ).bind(
      hex(await sha256(token)),
      githubId,
      iso(nowMs),
      iso(nowMs + sessionMaxAge * 1000),
      await githubIdHash(env, githubId),
    ),
  ]);
  if (inserted.meta.changes === 0) return null;
  return setCookie(sessionCookieName, token, { maxAge: sessionMaxAge });
}

export function endSessionCookie() {
  return setCookie(sessionCookieName, "", { maxAge: 0 });
}

export async function endSession(request, env) {
  const token = cookies(request).get(sessionCookieName);
  if (!token) return;
  await env.DB.prepare("DELETE FROM sessions WHERE token_sha256 = ?").bind(hex(await sha256(token))).run();
}

export async function readSession(request, env, nowMs) {
  const token = cookies(request).get(sessionCookieName);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT s.github_id, p.id, p.kind, p.display_name,
       EXISTS (SELECT 1 FROM forecast_versions f WHERE f.player_id = p.id) AS has_saved_forecast
     FROM sessions s LEFT JOIN players p ON p.github_id = s.github_id
     WHERE s.token_sha256 = ? AND s.expires_at > ?`,
  )
    .bind(hex(await sha256(token)), iso(nowMs))
    .first();
  if (!row) return null;
  return {
    githubId: row.github_id,
    player: row.id === null ? null : { id: row.id, kind: row.kind, display_name: row.display_name },
    hasSavedForecast: row.has_saved_forecast === 1,
  };
}

export async function requireSession(request, env, nowMs) {
  const session = await readSession(request, env, nowMs);
  if (!session) throw new HttpError(401, "no_session");
  return session;
}

export function bearerToken(request) {
  const parts = (request.headers.get("Authorization") ?? "").split(" ");
  return parts.length === 2 && parts[0].toLowerCase() === "bearer" && parts[1] ? parts[1] : null;
}

export async function readAgent(env, token) {
  const row = await env.DB.prepare(
    `SELECT p.id, p.kind, p.display_name,
       EXISTS (SELECT 1 FROM forecast_versions f WHERE f.player_id = p.id) AS has_saved_forecast
     FROM agent_tokens t JOIN players p ON p.id = t.player_id
     WHERE t.token_sha256 = ? AND t.revoked_at IS NULL AND p.kind = 'agent' AND p.retired_at IS NULL`,
  )
    .bind(hex(await sha256(token)))
    .first();
  if (!row) throw new HttpError(401, "bad_token");
  return {
    player: { id: row.id, kind: row.kind, display_name: row.display_name },
    hasSavedForecast: row.has_saved_forecast === 1,
  };
}

export async function requirePlayer(request, env, nowMs) {
  const token = bearerToken(request);
  if (token) return (await readAgent(env, token)).player;
  const session = await requireSession(request, env, nowMs);
  if (!session.player) throw new HttpError(404, "no_player");
  return session.player;
}
