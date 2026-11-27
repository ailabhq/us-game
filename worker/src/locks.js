import { canonicalDump } from "./canonical.js";
import { HttpError, iso, now } from "./http.js";
import { defaultCalendars, stampDigest } from "./ots.js";
import { hex } from "./session.js";

const settleMs = 60000;
const lockNamePattern = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})Z$/;
const encoder = new TextEncoder();

const lastVersionsAtLock = `
  SELECT f.player_id, f.question_id, f.version, f.low, f.median, f.high, f.model, f.rationale, f.server_time, f.receipt
  FROM forecast_versions f
  JOIN questions q ON q.id = f.question_id
  JOIN players p ON p.id = f.player_id
  WHERE q.lock_at = ?1 AND f.tombstone = 0
    AND (p.retired_at IS NULL OR p.retired_at >= ?1)
    AND f.version = (
      SELECT max(w.version) FROM forecast_versions w
      WHERE w.player_id = f.player_id AND w.question_id = f.question_id AND w.server_time <= ?1
    )`;

function lockAtOf(name) {
  const match = lockNamePattern.exec(name);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match;
  const lockAt = `${year}-${month}-${day}T${hour}:${minute}:00.000Z`;
  const ms = Date.parse(lockAt);
  return !Number.isNaN(ms) && iso(ms) === lockAt ? lockAt : null;
}

async function buildDump(env, lockAt) {
  const [questions, forecasts] = await env.DB.batch([
    env.DB.prepare("SELECT id FROM questions WHERE lock_at = ?").bind(lockAt),
    env.DB.prepare(lastVersionsAtLock).bind(lockAt),
  ]);
  if (questions.results.length === 0) return null;
  return canonicalDump(
    lockAt,
    questions.results.map((row) => row.id),
    forecasts.results,
  );
}

function passedLockAt(request, env, { lock }) {
  const lockAt = lockAtOf(lock);
  if (!lockAt || iso(now(request, env)) < lockAt) throw new HttpError(404, "not_found");
  return lockAt;
}

async function getDump(request, env, params) {
  const dump = await buildDump(env, passedLockAt(request, env, params));
  if (dump === null) throw new HttpError(404, "not_found");
  return new Response(dump, { headers: { "Content-Type": "application/json; charset=utf-8" } });
}

async function getOts(request, env, params) {
  const stamp = await env.DB.prepare("SELECT pending_ots FROM lock_stamps WHERE lock_at = ?")
    .bind(passedLockAt(request, env, params))
    .first();
  if (!stamp) throw new HttpError(404, "not_found");
  return new Response(new Uint8Array(stamp.pending_ots), { headers: { "Content-Type": "application/octet-stream" } });
}

function calendars(env) {
  return env.OTS_CALENDARS ? env.OTS_CALENDARS.split(",").map((url) => url.trim()) : defaultCalendars;
}

export async function stampLocks(env, nowMs) {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT lock_at FROM questions
     WHERE lock_at <= ? AND lock_at NOT IN (SELECT lock_at FROM lock_stamps)
     ORDER BY lock_at`,
  )
    .bind(iso(nowMs - settleMs))
    .all();
  for (const { lock_at: lockAt } of results) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(await buildDump(env, lockAt))));
    const ots = await stampDigest(digest, calendars(env));
    await env.DB.prepare(
      "INSERT OR IGNORE INTO lock_stamps (lock_at, digest, pending_ots, stamped_at) VALUES (?, ?, ?, ?)",
    )
      .bind(lockAt, hex(digest), ots, iso(nowMs))
      .run();
  }
}

export const lockRoutes = {
  "GET /api/locks/:lock/dump": getDump,
  "GET /api/locks/:lock/ots": getOts,
};
