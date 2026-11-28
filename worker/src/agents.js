import { turnForecasts, turnOf } from "./forecasts.js";
import { HttpError, iso, now, readJson } from "./http.js";
import { parseName } from "./players.js";
import { hex, randomToken, requireSession, sha256 } from "./session.js";

const maxActiveAgents = 3;
const agentColumns = "id, kind, display_name, created_at, retired_at";

async function requireOwner(request, env, nowMs) {
  const session = await requireSession(request, env, nowMs);
  if (!session.player) throw new HttpError(404, "no_player");
  return session.player;
}

async function ownedAgent(request, env, id) {
  const nowMs = now(request, env);
  const owner = await requireOwner(request, env, nowMs);
  const row = await env.DB.prepare(`SELECT ${agentColumns}, owner_id FROM players WHERE id = ? AND kind = 'agent'`)
    .bind(id)
    .first();
  if (!row) throw new HttpError(404, "not_found");
  const { owner_id: ownerId, ...agent } = row;
  if (ownerId !== owner.id) throw new HttpError(403, "not_owner");
  return { agent, at: iso(nowMs) };
}

function revokeTokens(env, agentId, at) {
  return env.DB.prepare("UPDATE agent_tokens SET revoked_at = ?2 WHERE player_id = ?1 AND revoked_at IS NULL").bind(
    agentId,
    at,
  );
}

async function issueToken(env, agentId, at) {
  const token = randomToken(32);
  const statements = [
    revokeTokens(env, agentId, at),
    env.DB.prepare(
      `INSERT INTO agent_tokens (token_sha256, player_id, created_at)
       SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM players WHERE id = ?2 AND kind = 'agent' AND retired_at IS NULL)`,
    ).bind(hex(await sha256(token)), agentId, at),
  ];
  return { token, statements };
}

async function listAgents(request, env) {
  const owner = await requireOwner(request, env, now(request, env));
  const { results } = await env.DB.prepare(
    `SELECT ${agentColumns} FROM players WHERE owner_id = ? ORDER BY created_at, rowid`,
  )
    .bind(owner.id)
    .all();
  return Response.json({ agents: results });
}

export async function insertAgent(env, { ownerId, name, key, at, operatorRun }) {
  const agent = { id: crypto.randomUUID(), kind: "agent", display_name: name, created_at: at, retired_at: null };
  const { token, statements } = await issueToken(env, agent.id, at);
  let inserted;
  try {
    [inserted] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO players (id, kind, display_name, display_key, owner_id, operator_run, created_at)
         SELECT ?1, 'agent', ?2, ?3, ?4, ?5, ?6
         WHERE EXISTS (SELECT 1 FROM players WHERE id = ?4 AND kind = 'human' AND deleted_at IS NULL)
           AND (SELECT count(*) FROM players WHERE owner_id = ?4 AND retired_at IS NULL) < ?7`,
      ).bind(agent.id, name, key, ownerId, operatorRun ? 1 : 0, at, maxActiveAgents),
      ...statements,
    ]);
  } catch (error) {
    if (String(error.message).includes("players.display_key")) throw new HttpError(409, "name_taken");
    throw error;
  }
  if (inserted.meta.changes === 0) {
    const live = await env.DB.prepare("SELECT 1 FROM players WHERE id = ? AND deleted_at IS NULL")
      .bind(ownerId)
      .first();
    throw live ? new HttpError(409, "agent_limit") : new HttpError(403, "account_deleted");
  }
  return { agent, token };
}

async function createAgent(request, env) {
  const nowMs = now(request, env);
  const owner = await requireOwner(request, env, nowMs);
  const body = await readJson(request);
  if (body?.attested !== true) throw new HttpError(422, "attestation_required");
  const { name, key } = parseName(body.name);
  const created = await insertAgent(env, { ownerId: owner.id, name, key, at: iso(nowMs), operatorRun: false });
  return Response.json(created, { status: 201 });
}

async function rotateToken(request, env, { id }) {
  const { agent, at } = await ownedAgent(request, env, id);
  const { token, statements } = await issueToken(env, agent.id, at);
  const [, inserted] = await env.DB.batch(statements);
  if (inserted.meta.changes === 0) throw new HttpError(409, "agent_retired");
  return Response.json({ agent, token });
}

async function retireAgent(request, env, { id }) {
  const { agent, at } = await ownedAgent(request, env, id);
  const [retired] = await env.DB.batch([
    env.DB.prepare("UPDATE players SET retired_at = coalesce(retired_at, ?2) WHERE id = ?1 RETURNING retired_at").bind(
      agent.id,
      at,
    ),
    revokeTokens(env, agent.id, at),
  ]);
  return Response.json({ agent: { ...agent, retired_at: retired.results[0].retired_at } });
}

async function agentForecasts(request, env, { id }) {
  const owner = await requireOwner(request, env, now(request, env));
  const row = await env.DB.prepare("SELECT id FROM players WHERE id = ? AND kind = 'agent' AND owner_id = ?")
    .bind(id, owner.id)
    .first();
  if (!row) throw new HttpError(404, "not_found");
  return turnForecasts(env, row.id, turnOf(request));
}

export const agentRoutes = {
  "GET /api/agents": listAgents,
  "POST /api/agents": createAgent,
  "POST /api/agents/:id/rotate": rotateToken,
  "POST /api/agents/:id/retire": retireAgent,
  "GET /api/agents/:id/forecasts": agentForecasts,
};
