import { publishedForecast, receiptOf } from "./canonical.js";
import { fail, iso, now, readJson } from "./http.js";
import { requirePlayer } from "./session.js";
import { TURN_ID } from "../../web/js/ext/predict/link.js";

const maxRationaleLength = 1000;
const maxModelLength = 200;

const forecastColumns =
  "player_id, question_id, version, low, median, high, model, rationale, server_time, receipt, tombstone";

// A model in the form of web/agents.md's placeholders, `<like this>`, is a template the Agent did not fill in.
const templateMarker = /^<[^<>]*>$/;

function isText(value, maxLength) {
  return typeof value === "string" && value.isWellFormed() && [...value].length <= maxLength;
}

function parseForecast(body, player) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw fail("bad_body");
  const { low, median, high } = body;
  if (![low, median, high].every(Number.isFinite) || !(low <= median && median <= high)) {
    throw fail("bad_forecast");
  }
  const model = body.model ?? null;
  if (model !== null && !(isText(model, maxModelLength) && model.trim())) throw fail("bad_model");
  if (model !== null && templateMarker.test(model.trim())) throw fail("placeholder_model");
  if (model === null && player.kind === "agent") throw fail("model_required");
  const rationale = body.rationale ?? null;
  if (rationale !== null && !isText(rationale, maxRationaleLength)) throw fail("bad_rationale");
  return { low, median, high, model, rationale };
}

async function appendVersion(request, env, player, question, fields) {
  const last = await env.DB.prepare(
    `SELECT q.lock_at, f.version, f.tombstone FROM questions q
     LEFT JOIN forecast_versions f ON f.question_id = q.id AND f.player_id = ?1
     WHERE q.id = ?2 ORDER BY f.version DESC LIMIT 1`,
  )
    .bind(player.id, question)
    .first();
  if (!last) throw fail("not_found");
  const serverTime = iso(now(request, env));
  if (last.lock_at <= serverTime) throw fail("locked");
  if (!fields && (last.version === null || last.tombstone === 1)) throw fail("not_found");
  const version = (last.version ?? 0) + 1;
  const forecast = fields && { ...fields, player: player.id, question, version };
  const receipt = forecast && (await receiptOf(forecast, serverTime));
  const written = await env.DB.prepare(
    `INSERT INTO forecast_versions (${forecastColumns})
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11
     WHERE EXISTS (SELECT 1 FROM questions WHERE id = ?2 AND lock_at > ?9)
       AND EXISTS (SELECT 1 FROM players WHERE id = ?1 AND deleted_at IS NULL AND retired_at IS NULL)
     ON CONFLICT DO NOTHING`,
  )
    .bind(
      player.id,
      question,
      version,
      forecast?.low ?? null,
      forecast?.median ?? null,
      forecast?.high ?? null,
      forecast?.model ?? null,
      forecast?.rationale ?? null,
      serverTime,
      receipt,
      forecast ? 0 : 1,
    )
    .run();
  if (written.meta.changes === 0) throw fail("conflict");
  return forecast ? { version, receipt, server_time: serverTime } : { version, server_time: serverTime };
}

function questionId({ series, period }) {
  return `${series}/${period}`;
}

async function putForecast(request, env, params) {
  const player = await requirePlayer(request, env, now(request, env));
  const fields = parseForecast(await readJson(request), player);
  return Response.json(await appendVersion(request, env, player, questionId(params), fields));
}

async function deleteForecast(request, env, params) {
  const player = await requirePlayer(request, env, now(request, env));
  return Response.json(await appendVersion(request, env, player, questionId(params), null));
}

const lastVersions = `
  SELECT ${forecastColumns} FROM forecast_versions f
  WHERE f.player_id = ?1 AND f.tombstone = 0
    AND f.version = (
      SELECT max(w.version) FROM forecast_versions w WHERE w.player_id = ?1 AND w.question_id = f.question_id
    )`;

async function getForecast(request, env, params) {
  const player = await requirePlayer(request, env, now(request, env));
  const row = await env.DB.prepare(`${lastVersions} AND f.question_id = ?2`).bind(player.id, questionId(params)).first();
  if (!row) throw fail("not_found");
  return Response.json({ forecast: publishedForecast(row) });
}

export function turnOf(request) {
  const turn = new URL(request.url).searchParams.get("turn");
  if (!TURN_ID.test(turn ?? "")) throw fail("bad_query");
  return turn;
}

export async function turnForecasts(env, playerId, turn) {
  const { results } = await env.DB.prepare(
    `${lastVersions} AND f.question_id IN (SELECT id FROM questions WHERE turn = ?2) ORDER BY f.question_id`,
  )
    .bind(playerId, turn)
    .all();
  return Response.json({ forecasts: results.map(publishedForecast) });
}

async function listForecasts(request, env) {
  const player = await requirePlayer(request, env, now(request, env));
  return turnForecasts(env, player.id, turnOf(request));
}

export const forecastRoutes = {
  "PUT /api/forecasts/:series/:period": putForecast,
  "DELETE /api/forecasts/:series/:period": deleteForecast,
  "GET /api/forecasts/:series/:period": getForecast,
  "GET /api/forecasts": listForecasts,
};
