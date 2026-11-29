import { insertAgent } from "./agents.js";
import { HttpError, iso, now, readJson } from "./http.js";
import { parseName } from "./players.js";
import { bearerToken } from "./session.js";
import { sha256, turnPattern } from "./util.js";

const questionIdPattern = /^(?!\.\.?\/)[A-Za-z0-9._-]+\/(?!\.\.?$)[A-Za-z0-9._-]+$/;
const instantPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;

async function requireOperator(request, env) {
  const token = bearerToken(request);
  if (!token || !env.OPS_TOKEN) throw new HttpError(401, "bad_token");
  const [sent, expected] = await Promise.all([sha256(token), sha256(env.OPS_TOKEN)]);
  if (!crypto.subtle.timingSafeEqual(sent, expected)) throw new HttpError(401, "bad_token");
}

function matches(pattern, value) {
  return typeof value === "string" && pattern.test(value);
}

function parseLockAt(raw) {
  const ms = matches(instantPattern, raw) ? Date.parse(raw) : NaN;
  if (Number.isNaN(ms)) return null;
  const lockAt = iso(ms);
  return lockAt.slice(0, 16) === raw.slice(0, 16) && lockAt.endsWith(":00.000Z") ? lockAt : null;
}

function parseQuestion(raw) {
  const lockAt = parseLockAt(raw?.lock_at);
  if (!matches(questionIdPattern, raw?.id) || !matches(turnPattern, raw?.turn) || !lockAt) {
    throw new HttpError(422, "bad_question", { question: typeof raw?.id === "string" ? raw.id : null });
  }
  return { id: raw.id, turn: raw.turn, lock_at: lockAt };
}

function parseQuestions(body) {
  if (!Array.isArray(body?.questions)) throw new HttpError(422, "bad_body");
  const questions = body.questions.map(parseQuestion);
  if (new Set(questions.map((q) => q.id)).size !== questions.length) throw new HttpError(422, "duplicate_question");
  return questions;
}

async function syncQuestions(request, env) {
  await requireOperator(request, env);
  const at = iso(now(request, env));
  const questions = parseQuestions(await readJson(request));
  const { results } = await env.DB.prepare(
    "SELECT id, turn, lock_at FROM questions WHERE id IN (SELECT value FROM json_each(?))",
  )
    .bind(JSON.stringify(questions.map((q) => q.id)))
    .all();
  const stored = new Map(results.map((row) => [row.id, row]));
  const changed = questions.filter((q) => {
    const old = stored.get(q.id);
    return !old || old.turn !== q.turn || old.lock_at !== q.lock_at;
  });
  const locked = changed.find((q) => q.lock_at <= at || stored.get(q.id)?.lock_at <= at);
  if (locked) throw new HttpError(409, "locked", { question: locked.id });
  if (changed.length > 0) {
    const upsert = env.DB.prepare(
      `INSERT INTO questions (id, turn, lock_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (id) DO UPDATE SET turn = excluded.turn, lock_at = excluded.lock_at
       WHERE questions.lock_at > ?4`,
    );
    await env.DB.batch(changed.map((q) => upsert.bind(q.id, q.turn, q.lock_at, at)));
  }
  return Response.json({ changed: changed.map((q) => q.id) });
}

async function exportPlayers(request, env) {
  await requireOperator(request, env);
  const { results } = await env.DB.prepare(
    `SELECT id, kind, display_name, owner_id, operator_run, created_at, retired_at, deleted_at
     FROM players ORDER BY id`,
  ).all();
  return Response.json({ players: results.map((row) => ({ ...row, operator_run: row.operator_run === 1 })) });
}

async function listVersions(request, env) {
  await requireOperator(request, env);
  const player = new URL(request.url).searchParams.get("player");
  if (!player) throw new HttpError(422, "bad_query");
  const { results } = await env.DB.prepare(
    `SELECT question_id AS question, version, low, median, high, model, rationale, server_time, receipt, tombstone
     FROM forecast_versions WHERE player_id = ? ORDER BY question_id, version`,
  )
    .bind(player)
    .all();
  return Response.json({ player, versions: results.map((row) => ({ ...row, tombstone: row.tombstone === 1 })) });
}

async function createOperatorAgent(request, env) {
  await requireOperator(request, env);
  const at = iso(now(request, env));
  const body = await readJson(request);
  const { name, key } = parseName(body?.name, { operator: true });
  const owner = await env.DB.prepare("SELECT 1 FROM players WHERE id = ? AND kind = 'human'")
    .bind(typeof body?.owner === "string" ? body.owner : "")
    .first();
  if (!owner) throw new HttpError(422, "bad_owner");
  const created = await insertAgent(env, { ownerId: body.owner, name, key, at, operatorRun: true });
  return Response.json(created, { status: 201 });
}

export const opsRoutes = {
  "PUT /api/ops/questions": syncQuestions,
  "GET /api/ops/players": exportPlayers,
  "GET /api/ops/versions": listVersions,
  "POST /api/ops/agents": createOperatorAgent,
};
