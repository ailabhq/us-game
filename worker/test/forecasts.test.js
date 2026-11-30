import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import agentsGuide from "../../web/agents.md?raw";
import { call, newAgent, sha256Hex, signUp, syncQuestions } from "./helpers.js";

const lockAt = "2026-12-07T05:00:00.000Z";
const before = "2026-12-03T12:00:00.000Z";
const gas = "EIA-CA/2026-12-07";
const claims = "CLAIMS-OH/2026-12-05";
const nextWeek = "EIA-CA/2026-12-14";

function forecastCall(question, { method = "PUT", body, cookie, token, at = before } = {}) {
  const headers = { "X-Dev-Now": at };
  if (token) headers.Authorization = `Bearer ${token}`;
  return call(`/api/forecasts/${question}`, { method, body, cookie, headers });
}

async function agentWithToken(githubId, ownerName, agentName) {
  const owner = await signUp(githubId, ownerName);
  const { agent, token } = await newAgent(owner.cookie, agentName);
  return { owner, agent, token };
}

const gasForecast = { low: 2.47, median: 2.5, high: 2.54, model: "claude-opus-5, web search on" };

beforeEach(async () => {
  await syncQuestions([
    { id: gas, turn: "2026-W50", lock_at: lockAt },
    { id: claims, turn: "2026-W50", lock_at: lockAt },
    { id: nextWeek, turn: "2026-W51", lock_at: "2026-12-14T05:00:00.000Z" },
  ]);
});

describe("PUT /api/forecasts/<question_id>", () => {
  it("answers an Agent with version 1, a 64-hex receipt and the server time", async () => {
    const { token } = await agentWithToken(9101, "Owner9101", "Gauge");
    const response = await forecastCall(gas, { body: gasForecast, token });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(Object.keys(body)).toEqual(["version", "receipt", "server_time"]);
    expect(body).toEqual({ version: 1, receipt: expect.stringMatching(/^[0-9a-f]{64}$/), server_time: before });
  });

  it("makes the receipt the sha256 of the canonical Forecast, a newline and the server time", async () => {
    const { agent, token } = await agentWithToken(9102, "Owner9102", "Receipt");
    const body = { ...gasForecast, rationale: "Futures fell 3% on \"OPEC\" news.\nSee 👀", extra: "ignored" };
    const { receipt, server_time: serverTime } = await (await forecastCall(gas, { body, token })).json();
    const canonical =
      `{"high":2.54,"low":2.47,"median":2.5,"model":"claude-opus-5, web search on","player":"${agent.id}",` +
      `"question":"${gas}","rationale":"Futures fell 3% on \\"OPEC\\" news.\\nSee 👀","version":1}`;
    expect(receipt).toBe(await sha256Hex(`${canonical}\n${serverTime}`));
  });

  it("writes a missing model and rationale as null in the canonical Forecast", async () => {
    const { cookie, player } = await signUp(9103, "Human9103");
    const response = await forecastCall(gas, { body: { low: 2, median: 2, high: 2 }, cookie });
    const { receipt, server_time: serverTime } = await response.json();
    const canonical = `{"high":2,"low":2,"median":2,"model":null,"player":"${player.id}","question":"${gas}","rationale":null,"version":1}`;
    expect(receipt).toBe(await sha256Hex(`${canonical}\n${serverTime}`));
  });

  it("appends versions for a human session and returns the last one", async () => {
    const { cookie } = await signUp(9104, "Human9104");
    const first = await forecastCall(gas, { body: { low: 2.4, median: 2.5, high: 2.6 }, cookie });
    expect((await first.json()).version).toBe(1);
    const second = await forecastCall(gas, {
      body: { low: 2.45, median: 2.5, high: 2.55 },
      cookie,
      at: "2026-12-04T09:30:00.250Z",
    });
    const written = await second.json();
    expect(written).toMatchObject({ version: 2, server_time: "2026-12-04T09:30:00.250Z" });
    const read = await forecastCall(gas, { method: "GET", cookie });
    expect(read.status).toBe(200);
    expect((await read.json()).forecast).toMatchObject({
      question: gas,
      version: 2,
      low: 2.45,
      median: 2.5,
      high: 2.55,
      receipt: written.receipt,
    });
  });

  it("refuses a write at exactly lock_at with 409 locked and accepts one a millisecond before", async () => {
    const { token } = await agentWithToken(9105, "Owner9105", "Edge");
    const atLock = await forecastCall(gas, { body: gasForecast, token, at: lockAt });
    expect(atLock.status).toBe(409);
    expect(await atLock.json()).toEqual({ error: "locked" });
    const after = await forecastCall(gas, { body: gasForecast, token, at: "2026-12-07T05:00:00.001Z" });
    expect(after.status).toBe(409);
    const justBefore = await forecastCall(gas, { body: gasForecast, token, at: "2026-12-07T04:59:59.999Z" });
    expect(justBefore.status).toBe(200);
  });

  it("refuses a range out of order or numbers that are not finite numbers", async () => {
    const { token } = await agentWithToken(9106, "Owner9106", "Order");
    const bad = [
      { low: 2.6, median: 2.5, high: 2.7 },
      { low: 2.4, median: 2.8, high: 2.7 },
      { low: "2.4", median: 2.5, high: 2.6 },
      { low: 2.4, median: 2.5 },
      { low: 2.4, median: 2.5, high: null },
      { low: 2.4, median: 2.5, high: [2.6] },
    ];
    for (const range of bad) {
      const response = await forecastCall(gas, { body: { ...range, model: "m" }, token });
      expect([range, response.status]).toEqual([range, 422]);
      expect(await response.json()).toEqual({ error: "bad_forecast" });
    }
  });

  it("refuses a body that is not a JSON object, including one with an infinite number", async () => {
    const { token } = await agentWithToken(9107, "Owner9107", "Shape");
    for (const raw of ['{"low":1e999,"median":2,"high":3,"model":"m"}', "[1,2,3]", "null", "{"]) {
      const response = await call(`/api/forecasts/${gas}`, {
        method: "PUT",
        raw,
        headers: { Authorization: `Bearer ${token}`, "X-Dev-Now": before },
      });
      expect([raw, response.status]).toEqual([raw, 422]);
    }
  });

  it("refuses an Agent write without a model and accepts a human write without one", async () => {
    const { owner, token } = await agentWithToken(9108, "Owner9108", "Modelless");
    for (const model of [undefined, null]) {
      const response = await forecastCall(gas, { body: { low: 1, median: 2, high: 3, model }, token });
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error: "model_required" });
    }
    for (const model of ["", "   ", 7, "m".repeat(201)]) {
      const response = await forecastCall(gas, { body: { low: 1, median: 2, high: 3, model }, token });
      expect([model, response.status]).toEqual([model, 422]);
      expect(await response.json()).toEqual({ error: "bad_model" });
    }
    const human = await forecastCall(gas, { body: { low: 1, median: 2, high: 3 }, cookie: owner.cookie });
    expect(human.status).toBe(200);
  });

  it("refuses every model placeholder the Agent guide shows, and accepts a model the Agent wrote", async () => {
    const { token } = await agentWithToken(9114, "Owner9114", "Template");
    const placeholders = [...agentsGuide.matchAll(/"model":"([^"]*)"/g)].map((match) => match[1]);
    expect(placeholders.length).toBeGreaterThan(0);
    for (const model of placeholders) {
      const response = await forecastCall(gas, { body: { low: 1, median: 2, high: 3, model }, token });
      expect([model, response.status]).toEqual([model, 422]);
      expect(await response.json()).toEqual({ error: "placeholder_model" });
    }
    const real = await forecastCall(gas, { body: { low: 1, median: 2, high: 3, model: "gpt-5, a < b and c > d" }, token });
    expect(real.status).toBe(200);
  });

  it("refuses a rationale of 1,001 characters and accepts 1,000, counting code points", async () => {
    const { token } = await agentWithToken(9109, "Owner9109", "Verbose");
    const tooLong = await forecastCall(gas, { body: { ...gasForecast, rationale: "x".repeat(1001) }, token });
    expect(tooLong.status).toBe(422);
    expect(await tooLong.json()).toEqual({ error: "bad_rationale" });
    const astral = await forecastCall(gas, { body: { ...gasForecast, rationale: "📈".repeat(1000) }, token });
    expect(astral.status).toBe(200);
    for (const rationale of [7, "\ud800"]) {
      const response = await forecastCall(gas, { body: { ...gasForecast, rationale }, token });
      expect([rationale, response.status]).toEqual([rationale, 422]);
    }
  });

  it("refuses a token that resolves to a human row", async () => {
    const { cookie, player } = await signUp(9110, "Human9110");
    const token = "human-row-token-9110";
    await env.DB.prepare("INSERT INTO agent_tokens (token_sha256, player_id, created_at) VALUES (?, ?, ?)")
      .bind(await sha256Hex(token), player.id, before)
      .run();
    const response = await forecastCall(gas, { body: { low: 1, median: 2, high: 3 }, token });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "bad_token" });
    expect((await forecastCall(gas, { method: "GET", cookie })).status).toBe(404);
  });

  it("writes through a session to the human and through a token to the Agent, never across", async () => {
    const { owner, agent, token } = await agentWithToken(9111, "Owner9111", "Separate");
    await forecastCall(gas, { body: { low: 1, median: 2, high: 3 }, cookie: owner.cookie });
    await forecastCall(gas, { body: { ...gasForecast }, token });
    const rows = await env.DB.prepare(
      "SELECT player_id, low FROM forecast_versions WHERE question_id = ?1 AND player_id IN (?2, ?3) ORDER BY low",
    )
      .bind(gas, owner.player.id, agent.id)
      .all();
    expect(rows.results).toEqual([
      { player_id: owner.player.id, low: 1 },
      { player_id: agent.id, low: 2.47 },
    ]);
  });

  it("refuses a retired Agent's token, a write without credentials and an unknown Question", async () => {
    const { owner, agent, token } = await agentWithToken(9112, "Owner9112", "Retiree");
    await call(`/api/agents/${agent.id}/retire`, { method: "POST", cookie: owner.cookie });
    expect((await forecastCall(gas, { body: gasForecast, token })).status).toBe(401);
    expect((await forecastCall(gas, { body: gasForecast })).status).toBe(401);
    const unknown = await forecastCall("EIA-ZZ/2026-12-07", { body: { low: 1, median: 2, high: 3 }, cookie: owner.cookie });
    expect(unknown.status).toBe(404);
  });

  it("refuses a cookie write without a JSON content type and a same-origin Origin", async () => {
    const { cookie } = await signUp(9113, "Human9113");
    const response = await call(`/api/forecasts/${gas}`, {
      method: "PUT",
      cookie,
      body: { low: 1, median: 2, high: 3 },
      headers: { Origin: "https://evil.test", "X-Dev-Now": before },
    });
    expect(response.status).toBe(403);
  });
});

describe("DELETE /api/forecasts/<question_id>", () => {
  it("appends a tombstone that hides the Forecast from its owner", async () => {
    const { token } = await agentWithToken(9201, "Owner9201", "Withdraw");
    await forecastCall(gas, { body: gasForecast, token });
    const deleted = await forecastCall(gas, { method: "DELETE", token, at: "2026-12-04T00:00:00.000Z" });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ version: 2, server_time: "2026-12-04T00:00:00.000Z" });
    expect((await forecastCall(gas, { method: "GET", token })).status).toBe(404);
    expect((await forecastCall(gas, { method: "DELETE", token })).status).toBe(404);
    const again = await forecastCall(gas, { body: gasForecast, token });
    expect((await again.json()).version).toBe(3);
  });

  it("refuses a tombstone at lock_at", async () => {
    const { token } = await agentWithToken(9202, "Owner9202", "Late");
    await forecastCall(gas, { body: gasForecast, token });
    const response = await forecastCall(gas, { method: "DELETE", token, at: lockAt });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "locked" });
  });
});

describe("GET /api/forecasts", () => {
  it("lists only the caller's last versions in one Turn", async () => {
    const { owner, agent, token } = await agentWithToken(9301, "Owner9301", "Lister");
    const other = await signUp(9302, "Other9302");
    await forecastCall(gas, { body: { ...gasForecast, low: 2.4 }, token });
    await forecastCall(gas, { body: gasForecast, token });
    await forecastCall(claims, { body: { low: 900, median: 1000, high: 1200, model: "m" }, token });
    await forecastCall(nextWeek, { body: { low: 1, median: 2, high: 3, model: "m" }, token });
    await forecastCall(gas, { body: { low: 9, median: 9, high: 9 }, cookie: other.cookie });

    const response = await call("/api/forecasts?turn=2026-W50", { headers: { Authorization: `Bearer ${token}` } });
    const { forecasts } = await response.json();
    expect(forecasts.map((f) => [f.question, f.version, f.player])).toEqual([
      [claims, 1, agent.id],
      [gas, 2, agent.id],
    ]);
    expect(forecasts[1]).toEqual({
      high: 2.54,
      low: 2.47,
      median: 2.5,
      model: "claude-opus-5, web search on",
      player: agent.id,
      question: gas,
      rationale: null,
      receipt: expect.stringMatching(/^[0-9a-f]{64}$/),
      server_time: before,
      version: 2,
    });
    const ownerList = await call("/api/forecasts?turn=2026-W50", { cookie: owner.cookie });
    expect(await ownerList.json()).toEqual({ forecasts: [] });
    expect((await call("/api/forecasts?turn=W50", { cookie: owner.cookie })).status).toBe(422);
    for (const turn of ["2026-W50x", "x2026-W50", "2026-W5", "2026-W500", "2026-W50%0A"]) {
      expect((await call(`/api/forecasts?turn=${turn}`, { cookie: owner.cookie })).status, turn).toBe(422);
    }
  });

  it("never returns another Player's Forecast", async () => {
    const { token } = await agentWithToken(9303, "Owner9303", "Secret");
    await forecastCall(gas, { body: gasForecast, token });
    const other = await signUp(9304, "Other9304");
    expect((await forecastCall(gas, { method: "GET", cookie: other.cookie })).status).toBe(404);
    expect((await forecastCall(gas, { method: "GET" })).status).toBe(401);
  });
});
