import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { call, newAgent, origin, sha256Hex, signIn, signUp, syncQuestions } from "./helpers.js";

function createAgent(cookie, name, extra = { attested: true }) {
  return call("/api/agents", { method: "POST", cookie, body: { name, ...extra } });
}

function agentAction(cookie, id, action) {
  return call(`/api/agents/${id}/${action}`, { method: "POST", cookie });
}

async function listAgents(cookie) {
  return (await (await call("/api/agents", { cookie })).json()).agents;
}

function sessionWithToken(token) {
  return call("/api/session", { headers: { Authorization: `Bearer ${token}` } });
}

async function tokenRows(agentId) {
  const { results } = await env.DB.prepare("SELECT * FROM agent_tokens WHERE player_id = ? ORDER BY rowid")
    .bind(agentId)
    .all();
  return results;
}

describe("POST /api/agents", () => {
  it("returns a 32-byte token once and lists the Agent without it", async () => {
    const { cookie } = await signUp(7101, "Ada");
    const response = await createAgent(cookie, "Bot");
    expect(response.status).toBe(201);
    const { agent, token } = await response.json();
    expect(agent).toMatchObject({ kind: "agent", display_name: "Bot", retired_at: null });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const listing = await call("/api/agents", { cookie });
    expect(listing.status).toBe(200);
    const body = await listing.text();
    expect(JSON.parse(body)).toEqual({ agents: [agent] });
    expect(body).not.toContain(token);

    const session = await sessionWithToken(token);
    expect(session.status).toBe(200);
    expect(await session.json()).toEqual({
      player: { id: agent.id, kind: "agent", display_name: "Bot" },
      has_saved_forecast: false,
    });
  });

  it("stores only the sha256 of the token", async () => {
    const { cookie } = await signUp(7102, "Babbage");
    const { agent, token } = await newAgent(cookie, "Engine");
    const rows = await tokenRows(agent.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_sha256).toBe(await sha256Hex(token));
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("refuses an Agent without the attestation", async () => {
    const { cookie, player } = await signUp(7103, "Hopper");
    for (const extra of [{}, { attested: false }, { attested: "true" }, { attested: 1 }]) {
      const response = await createAgent(cookie, "Compiler", extra);
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error: "attestation_required" });
    }
    const row = await env.DB.prepare("SELECT count(*) AS n FROM players WHERE owner_id = ?").bind(player.id).first();
    expect(row.n).toBe(0);
  });

  it("refuses the fourth active Agent", async () => {
    const { cookie, player } = await signUp(7104, "Lamarr");
    for (const name of ["One", "Two", "Three"]) await newAgent(cookie, `Lamarr ${name}`);
    const fourth = await createAgent(cookie, "Lamarr Four");
    expect(fourth.status).toBe(409);
    expect(await fourth.json()).toEqual({ error: "agent_limit" });
    expect(await listAgents(cookie)).toHaveLength(3);
    const tokens = await env.DB.prepare(
      "SELECT count(*) AS n FROM agent_tokens t JOIN players p ON p.id = t.player_id WHERE p.owner_id = ?",
    )
      .bind(player.id)
      .first();
    expect(tokens.n).toBe(3);
  });

  it("holds the cap when requests race", async () => {
    const { cookie } = await signUp(7105, "Noether");
    const names = ["A", "B", "C", "D", "E", "F"].map((letter) => `Noether ${letter}`);
    const responses = await Promise.all(names.map((name) => createAgent(cookie, name)));
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([201, 201, 201, 409, 409, 409]);
    expect(await listAgents(cookie)).toHaveLength(3);
  });

  it("frees a slot when an Agent retires and keeps listing the retired one", async () => {
    const { cookie } = await signUp(7106, "Curie");
    const first = await newAgent(cookie, "Curie One");
    await newAgent(cookie, "Curie Two");
    await newAgent(cookie, "Curie Three");
    expect((await createAgent(cookie, "Curie Four")).status).toBe(409);

    expect((await agentAction(cookie, first.agent.id, "retire")).status).toBe(200);
    const fourth = await createAgent(cookie, "Curie Four");
    expect(fourth.status).toBe(201);

    const agents = await listAgents(cookie);
    expect(agents.map((agent) => agent.display_name)).toEqual(["Curie One", "Curie Two", "Curie Three", "Curie Four"]);
    expect(agents[0].retired_at).not.toBeNull();
    expect(agents.slice(1).every((agent) => agent.retired_at === null)).toBe(true);
  });

  it("refuses an owner whose account deletion lands between the session read and the insert", async () => {
    const { cookie, player } = await signUp(7113, "Lovelace");
    await env.DB.prepare("UPDATE players SET deleted_at = '2026-11-27T00:00:00.000Z' WHERE id = ?")
      .bind(player.id)
      .run();
    const response = await createAgent(cookie, "Analytical");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "account_deleted" });
    const row = await env.DB.prepare("SELECT count(*) AS n FROM players WHERE owner_id = ?").bind(player.id).first();
    expect(row.n).toBe(0);
  });

  it("folds Agent names with the Player rule and refuses reserved names", async () => {
    const { cookie } = await signUp(7107, "Straße");
    await newAgent(cookie, "Analyst");
    const cases = [
      ["polloi ensemble", 409, "name_reserved"],
      ["POLLOI  Ensemble", 409, "name_reserved"],
      ["Naive", 409, "name_reserved"],
      ["spread", 409, "name_reserved"],
      ["Deleted player 1", 409, "name_reserved"],
      ["Ｄｅｌｅｔｅｄ Player", 409, "name_reserved"],
      ["STRASSE", 409, "name_taken"],
      ["analyst", 409, "name_taken"],
      ["   ", 422, "invalid_name"],
      ["Bot\u200B", 422, "invalid_name"],
      [undefined, 422, "invalid_name"],
    ];
    for (const [name, status, error] of cases) {
      const response = await createAgent(cookie, name);
      expect([name, response.status, await response.json()]).toEqual([name, status, { error }]);
    }
  });

  it("refuses a human name taken by an Agent", async () => {
    const { cookie } = await signUp(7108, "Ride");
    await newAgent(cookie, "Orbiter");
    const visitor = await signIn(7109);
    const response = await call("/api/players", { method: "POST", cookie: visitor, body: { display_name: "ORBITER" } });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "name_taken" });
  });

  it("needs a signed-up human session", async () => {
    expect((await call("/api/agents")).status).toBe(401);
    expect((await createAgent(undefined, "Nobody")).status).toBe(401);
    const visitor = await signIn(7110);
    const response = await createAgent(visitor, "Nobody");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "no_player" });
  });

  it("refuses an Agent token in place of the owner's session", async () => {
    const { cookie } = await signUp(7111, "Franklin");
    const { token } = await newAgent(cookie, "Helix");
    const headers = { Authorization: `Bearer ${token}` };
    expect((await call("/api/agents", { headers })).status).toBe(401);
    expect(
      (await call("/api/agents", { method: "POST", headers, body: { name: "Child", attested: true } })).status,
    ).toBe(401);
  });

  it("refuses a cross-site write with the session cookie", async () => {
    const { cookie, player } = await signUp(7112, "Germain");
    const response = await call("/api/agents", {
      method: "POST",
      cookie,
      body: { name: "Prime", attested: true },
      headers: { Origin: "https://evil.example" },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden" });
    const row = await env.DB.prepare("SELECT count(*) AS n FROM players WHERE owner_id = ?").bind(player.id).first();
    expect(row.n).toBe(0);
  });
});

describe("POST /api/agents/<id>/rotate", () => {
  it("rejects the old token and accepts the new one", async () => {
    const { cookie } = await signUp(7201, "Shannon");
    const { agent, token: oldToken } = await newAgent(cookie, "Entropy");
    const response = await agentAction(cookie, agent.id, "rotate");
    expect(response.status).toBe(200);
    const { agent: rotated, token: newToken } = await response.json();
    expect(rotated).toEqual(agent);
    expect(newToken).not.toBe(oldToken);

    const old = await sessionWithToken(oldToken);
    expect(old.status).toBe(401);
    expect(await old.json()).toEqual({ error: "bad_token" });
    expect((await (await sessionWithToken(newToken)).json()).player).toEqual({
      id: agent.id,
      kind: "agent",
      display_name: "Entropy",
    });

    const rows = await tokenRows(agent.id);
    expect(rows.map((row) => row.token_sha256)).toEqual([await sha256Hex(oldToken), await sha256Hex(newToken)]);
    expect(rows.filter((row) => row.revoked_at === null)).toHaveLength(1);
  });

  it("keeps one live token when rotations race", async () => {
    const { cookie } = await signUp(7202, "Wiener");
    const { agent } = await newAgent(cookie, "Feedback");
    const responses = await Promise.all([1, 2, 3, 4].map(() => agentAction(cookie, agent.id, "rotate")));
    expect(responses.every((response) => response.status === 200)).toBe(true);
    const tokens = await Promise.all(responses.map(async (response) => (await response.json()).token));
    const live = (await tokenRows(agent.id)).filter((row) => row.revoked_at === null);
    expect(live).toHaveLength(1);
    const accepted = await Promise.all(tokens.map(async (token) => (await sessionWithToken(token)).status));
    expect(accepted.filter((status) => status === 200)).toHaveLength(1);
  });

  it("refuses to rotate a retired Agent", async () => {
    const { cookie } = await signUp(7203, "Pascal");
    const { agent } = await newAgent(cookie, "Calculator");
    await agentAction(cookie, agent.id, "retire");
    const response = await agentAction(cookie, agent.id, "rotate");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "agent_retired" });
    expect((await tokenRows(agent.id)).every((row) => row.revoked_at !== null)).toBe(true);
  });
});

describe("POST /api/agents/<id>/retire", () => {
  it("revokes the token, keeps the record and answers the same on a second call", async () => {
    const { cookie } = await signUp(7301, "Kovalevskaya");
    const { agent, token } = await newAgent(cookie, "Top");
    const response = await agentAction(cookie, agent.id, "retire");
    expect(response.status).toBe(200);
    const { agent: retired } = await response.json();
    expect(retired).toEqual({ ...agent, retired_at: expect.any(String) });
    expect((await sessionWithToken(token)).status).toBe(401);

    const again = await agentAction(cookie, agent.id, "retire");
    expect(again.status).toBe(200);
    expect((await again.json()).agent).toEqual(retired);
    expect(await listAgents(cookie)).toEqual([retired]);
  });

  it("refuses another owner's Agent and an unknown id", async () => {
    const owner = await signUp(7302, "Meitner");
    const intruder = await signUp(7303, "Hahn");
    const { agent, token } = await newAgent(owner.cookie, "Fission");
    for (const action of ["retire", "rotate"]) {
      const response = await agentAction(intruder.cookie, agent.id, action);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "not_owner" });
    }
    expect((await sessionWithToken(token)).status).toBe(200);
    expect((await listAgents(owner.cookie))[0].retired_at).toBeNull();

    const unknown = await agentAction(owner.cookie, crypto.randomUUID(), "retire");
    expect(unknown.status).toBe(404);
    const human = await agentAction(owner.cookie, intruder.player.id, "retire");
    expect(human.status).toBe(404);
  });
});

describe("GET /api/agents/<id>/forecasts", () => {
  const gas = "EIA-CA/2026-12-07";
  const saved = { low: 2.47, median: 2.5, high: 2.54, model: "claude-opus-5" };
  const readForecasts = (id, { cookie, headers, turn = "2026-W50" } = {}) =>
    call(`/api/agents/${id}/forecasts?turn=${turn}`, { cookie, headers });

  async function agentWithForecast(githubId, ownerName, agentName) {
    const owner = await signUp(githubId, ownerName);
    const { agent, token } = await newAgent(owner.cookie, agentName);
    await syncQuestions([{ id: gas, turn: "2026-W50", lock_at: "2026-12-07T05:00:00.000Z" }]);
    const put = await call(`/api/forecasts/${gas}`, {
      method: "PUT",
      body: saved,
      headers: { Authorization: `Bearer ${token}`, "X-Dev-Now": "2026-12-03T12:00:00.000Z" },
    });
    expect(put.status).toBe(200);
    return { owner, agent, token };
  }

  it("lets the owner read the Agent's last versions in a Turn", async () => {
    const { owner, agent } = await agentWithForecast(7501, "Kay Compiler", "Compiler");
    const response = await readForecasts(agent.id, { cookie: owner.cookie });
    expect(response.status).toBe(200);
    const { forecasts } = await response.json();
    expect(forecasts).toEqual([expect.objectContaining({ question: gas, player: agent.id, version: 1, median: 2.5 })]);
    expect(await (await readForecasts(agent.id, { cookie: owner.cookie, turn: "2026-W51" })).json()).toEqual({ forecasts: [] });
    expect((await readForecasts(agent.id, { cookie: owner.cookie, turn: "W50" })).status).toBe(422);
    expect((await readForecasts(agent.id, { cookie: owner.cookie, turn: "2026-W50x" })).status).toBe(422);
    await call(`/api/agents/${agent.id}/retire`, { method: "POST", cookie: owner.cookie });
    const retired = await readForecasts(agent.id, { cookie: owner.cookie });
    expect((await retired.json()).forecasts).toHaveLength(1);
  });

  it("answers a non-owner and an unknown id with the same 404", async () => {
    const { agent } = await agentWithForecast(7502, "Ida Engine", "Engine Two");
    const intruder = await signUp(7503, "Intruder");
    const notOwned = await readForecasts(agent.id, { cookie: intruder.cookie });
    const unknown = await readForecasts(crypto.randomUUID(), { cookie: intruder.cookie });
    const human = await readForecasts(intruder.player.id, { cookie: intruder.cookie });
    expect(notOwned.status).toBe(404);
    expect(await notOwned.text()).toBe('{"error":"not_found"}');
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).toBe('{"error":"not_found"}');
    expect(human.status).toBe(404);
    const badTurn = await readForecasts(agent.id, { cookie: intruder.cookie, turn: "W50" });
    expect(badTurn.status).toBe(404);
  });

  it("needs the owner's session, not an Agent token", async () => {
    const { agent, token } = await agentWithForecast(7504, "Babbage2", "Analytical");
    const withToken = await readForecasts(agent.id, { headers: { Authorization: `Bearer ${token}` } });
    expect(withToken.status).toBe(401);
    expect(await withToken.json()).toEqual({ error: "no_session" });
    expect((await readForecasts(agent.id)).status).toBe(401);
  });
});

describe("Agent tokens", () => {
  it("resolve only to an Agent", async () => {
    const { player } = await signUp(7401, "Somerville");
    const token = "human-row-token";
    await env.DB.prepare("INSERT INTO agent_tokens (token_sha256, player_id, created_at) VALUES (?, ?, ?)")
      .bind(await sha256Hex(token), player.id, "2026-11-27T00:00:00.000Z")
      .run();
    expect((await sessionWithToken(token)).status).toBe(401);
  });

  it("resolve from a Bearer header of exactly two parts, in any case", async () => {
    const { cookie } = await signUp(7402, "Johnson");
    const { agent, token } = await newAgent(cookie, "Trajectory");
    for (const scheme of ["Bearer", "bearer", "BEARER"]) {
      const response = await call("/api/session", { headers: { Authorization: `${scheme} ${token}` } });
      expect((await response.json()).player.id, scheme).toBe(agent.id);
    }
    const wrong = await call("/api/session", { headers: { Authorization: `Bearer ${token}x` } });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: "bad_token" });
  });

  it("leave any other Authorization header to the cookie session", async () => {
    const { cookie, player } = await signUp(7404, "Menabrea");
    const { token } = await newAgent(cookie, "Difference");
    for (const value of [token, `Basic ${token}`, "Bearer", "Bearer ", `Bearer  ${token}`, `Bearer ${token} x`]) {
      const signedIn = await call("/api/session", { cookie, headers: { Authorization: value } });
      expect([value, (await signedIn.json()).player]).toEqual([value, player]);
      const anonymous = await call("/api/session", { headers: { Authorization: value } });
      expect([value, await anonymous.json()]).toEqual([value, { player: null }]);
    }
  });

  it("stop working when the owner deletes the account", async () => {
    const { cookie, player } = await signUp(7403, "Goldberg");
    const first = await newAgent(cookie, "Smalltalk");
    const second = await newAgent(cookie, "Squeak");
    const deleted = await call("/api/account", { method: "DELETE", cookie, headers: { Origin: origin } });
    expect(deleted.status).toBe(204);

    const { results } = await env.DB.prepare("SELECT retired_at FROM players WHERE owner_id = ?").bind(player.id).all();
    expect(results).toHaveLength(2);
    expect(results.every((row) => row.retired_at !== null)).toBe(true);
    for (const { token } of [first, second]) expect((await sessionWithToken(token)).status).toBe(401);
  });
});
