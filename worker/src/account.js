import { githubIdHash } from "./auth.js";
import { HttpError, iso, now } from "./http.js";
import { deletedName, displayKey } from "./players.js";
import { endSessionCookie, requireSession } from "./session.js";

const deletePrivateVersions = `
  DELETE FROM forecast_versions
  WHERE player_id = ?1
    AND NOT EXISTS (
      SELECT 1 FROM questions q
      WHERE q.id = forecast_versions.question_id
        AND q.lock_at <= ?2
        AND forecast_versions.version = (
          SELECT max(w.version) FROM forecast_versions w
          WHERE w.player_id = ?1 AND w.question_id = q.id AND w.server_time <= q.lock_at
        )
    )`;

async function deleteAccount(request, env) {
  const nowMs = now(request, env);
  const session = await requireSession(request, env, nowMs);
  if (!session.player) throw new HttpError(404, "no_player");
  const at = iso(nowMs);
  const { id } = session.player;
  const name = deletedName(id);
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO deleted_github_ids (github_id_hash, deleted_at) VALUES (?, ?)").bind(
      await githubIdHash(env, session.githubId),
      at,
    ),
    env.DB.prepare(
      "UPDATE players SET display_name = ?, display_key = ?, github_id = NULL, deleted_at = ? WHERE id = ?",
    ).bind(name, displayKey(name), at, id),
    env.DB.prepare(
      `UPDATE agent_tokens SET revoked_at = ?
       WHERE revoked_at IS NULL AND player_id IN (SELECT id FROM players WHERE owner_id = ?)`,
    ).bind(at, id),
    env.DB.prepare("UPDATE players SET retired_at = ? WHERE owner_id = ? AND retired_at IS NULL").bind(at, id),
    env.DB.prepare(deletePrivateVersions).bind(id, at),
    env.DB.prepare("DELETE FROM sessions WHERE github_id = ?").bind(session.githubId),
  ]);
  return new Response(null, { status: 204, headers: { "Set-Cookie": endSessionCookie() } });
}

export const accountRoutes = {
  "DELETE /api/account": deleteAccount,
};
