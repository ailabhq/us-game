import { hex, sha256 } from "./session.js";

export function canonicalForecast(f) {
  return JSON.stringify({
    high: f.high,
    low: f.low,
    median: f.median,
    model: f.model,
    player: f.player,
    question: f.question,
    rationale: f.rationale,
    version: f.version,
  });
}

export async function receiptOf(forecast, serverTime) {
  return hex(await sha256(`${canonicalForecast(forecast)}\n${serverTime}`));
}

export function publishedForecast(row) {
  return {
    high: row.high,
    low: row.low,
    median: row.median,
    model: row.model,
    player: row.player_id,
    question: row.question_id,
    rationale: row.rationale,
    receipt: row.receipt,
    server_time: row.server_time,
    version: row.version,
  };
}
