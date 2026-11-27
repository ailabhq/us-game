import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { call, readSession, register, sessionCookie, sessionCount, signIn, signUp } from "./helpers.js";

const deletedAt = "2026-11-27T12:00:00.000Z";

const dumpRows = `
  SELECT v.* FROM forecast_versions v JOIN questions q ON q.id = v.question_id
  WHERE q.lock_at <= ?1
    AND v.version = (
      SELECT max(w.version) FROM forecast_versions w
      WHERE w.player_id = v.player_id AND w.question_id = v.question_id AND w.server_time <= q.lock_at
    )
  ORDER BY v.player_id, v.question_id`;

function version(playerId, questionId, number, serverTime, tombstone = false) {
  const values = tombstone ? [null, null, null, null] : [1, 2, 3, `receipt-${number}`];
  return env.DB.prepare(
    `INSERT INTO forecast_versions (player_id, question_id, version, low, median, high, receipt, server_time, tombstone)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(playerId, questionId, number, ...values, serverTime, tombstone ? 1 : 0);
}

function agent(id, ownerId, name, retiredAt = null) {
  return [
    env.DB.prepare(
      `INSERT INTO players (id, kind, display_name, display_key, owner_id, created_at, retired_at)
       VALUES (?, 'agent', ?, ?, ?, '2026-11-01T00:00:00.000Z', ?)`,
    ).bind(id, name, name.toLowerCase(), ownerId, retiredAt),
    env.DB.prepare(
      "INSERT INTO agent_tokens (token_sha256, player_id, created_at) VALUES (?, ?, '2026-11-01T00:00:00.000Z')",
    ).bind(`hash-${id}`, id),
  ];
}

describe("DELETE /api/account", () => {
  it("anonymises the Player, ends its sessions, retires its Agents and keeps only what passed Locks published", async () => {
    const { cookie, player } = await signUp(6101, "Ada");
    const otherBrowser = await signIn(6101);
    const other = await signUp(6102, "Babbage");
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO questions (id, turn, lock_at) VALUES
           ('q-w47', '2026-W47', '2026-11-23T05:00:00.000Z'),
           ('q-w48', '2026-W48', '2026-11-27T12:00:00.000Z'),
           ('q-w49', '2026-W49', '2026-11-30T05:00:00.000Z')`,
      ),
      version(player.id, "q-w47", 1, "2026-11-20T10:00:00.000Z"),
      version(player.id, "q-w47", 2, "2026-11-21T10:00:00.000Z"),
      version(player.id, "q-w47", 3, "2026-11-22T10:00:00.000Z", true),
      version(player.id, "q-w48", 1, "2026-11-25T10:00:00.000Z"),
      version(player.id, "q-w48", 2, "2026-11-26T10:00:00.000Z"),
      version(player.id, "q-w49", 1, "2026-11-26T11:00:00.000Z"),
      version(other.player.id, "q-w47", 1, "2026-11-20T10:00:00.000Z"),
      version(other.player.id, "q-w49", 1, "2026-11-26T11:00:00.000Z"),
      ...agent("agent-a", player.id, "Ada Bot"),
      ...agent("agent-b", player.id, "Ada Bot 2", "2026-11-10T00:00:00.000Z"),
      ...agent("agent-c", other.player.id, "Babbage Bot"),
    ]);
    const dumpBefore = (await env.DB.prepare(dumpRows).bind(deletedAt).all()).results;
    const otherBefore = (
      await env.DB.prepare("SELECT * FROM forecast_versions WHERE player_id = ?").bind(other.player.id).all()
    ).results;

    const response = await call("/api/account", { method: "DELETE", cookie, headers: { "X-Dev-Now": deletedAt } });

    expect(response.status).toBe(204);
    expect(response.headers.get("Set-Cookie")).toMatch(/^session=; .*Max-Age=0/);
    expect(await readSession(cookie)).toEqual({ player: null });
    expect(await readSession(otherBrowser)).toEqual({ player: null });
    expect(await sessionCount(6101)).toBe(0);

    const row = await env.DB.prepare("SELECT * FROM players WHERE id = ?").bind(player.id).first();
    expect(row).toMatchObject({ kind: "human", github_id: null, deleted_at: deletedAt });
    expect(row.display_name).not.toContain("Ada");

    const agents = (
      await env.DB.prepare("SELECT id, retired_at FROM players WHERE kind = 'agent' ORDER BY id").all()
    ).results;
    expect(agents).toEqual([
      { id: "agent-a", retired_at: deletedAt },
      { id: "agent-b", retired_at: "2026-11-10T00:00:00.000Z" },
      { id: "agent-c", retired_at: null },
    ]);
    const tokens = (
      await env.DB.prepare("SELECT player_id, revoked_at FROM agent_tokens ORDER BY player_id").all()
    ).results;
    expect(tokens).toEqual([
      { player_id: "agent-a", revoked_at: deletedAt },
      { player_id: "agent-b", revoked_at: deletedAt },
      { player_id: "agent-c", revoked_at: null },
    ]);

    expect((await env.DB.prepare(dumpRows).bind(deletedAt).all()).results).toEqual(dumpBefore);
    const kept = (
      await env.DB.prepare("SELECT question_id, version FROM forecast_versions WHERE player_id = ? ORDER BY question_id")
        .bind(player.id)
        .all()
    ).results;
    expect(kept).toEqual([
      { question_id: "q-w47", version: 3 },
      { question_id: "q-w48", version: 2 },
    ]);
    expect(
      (await env.DB.prepare("SELECT * FROM forecast_versions WHERE player_id = ?").bind(other.player.id).all()).results,
    ).toEqual(otherBefore);

    const again = await call("/auth/dev?github_id=6101&created_at=2020-01-01T00:00:00Z");
    expect(again.headers.get("Location")).toBe("/?signin_error=account_deleted");
    expect(sessionCookie(again)).toBeUndefined();
  });

  it("needs a session", async () => {
    const response = await call("/api/account", { method: "DELETE" });
    expect(response.status).toBe(401);
  });

  it("needs a Player", async () => {
    const cookie = await signIn(6201);
    const response = await call("/api/account", { method: "DELETE", cookie });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "no_player" });
    expect(await readSession(cookie)).toEqual({ player: null, signed_in: true });
  });

  it("keeps the version saved exactly at Lock and drops one saved a millisecond later", async () => {
    const { cookie, player } = await signUp(6301, "Somerville");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO questions (id, turn, lock_at) VALUES ('q-edge', '2026-W48', '2026-11-23T05:00:00.000Z')"),
      version(player.id, "q-edge", 1, "2026-11-23T05:00:00.000Z"),
      version(player.id, "q-edge", 2, "2026-11-23T05:00:00.001Z"),
    ]);
    await call("/api/account", { method: "DELETE", cookie, headers: { "X-Dev-Now": deletedAt } });
    const kept = (
      await env.DB.prepare("SELECT version FROM forecast_versions WHERE player_id = ?").bind(player.id).all()
    ).results;
    expect(kept).toEqual([{ version: 1 }]);
  });

  it("leaves no session and no new Player when a sign-in races the deletion", async () => {
    for (let round = 0; round < 20; round++) {
      const githubId = 6400 + round;
      const { cookie } = await signUp(githubId, `Racer ${githubId}`);
      const [deleted, signin] = await Promise.all([
        call("/api/account", { method: "DELETE", cookie }),
        call(`/auth/dev?github_id=${githubId}&created_at=2020-01-01T00:00:00Z`),
      ]);
      expect(deleted.status).toBe(204);
      const raced = sessionCookie(signin);
      if (raced) expect((await register(raced, `Reborn ${githubId}`)).status).not.toBe(201);
      expect(await sessionCount(githubId), `round ${round}`).toBe(0);
      const players = await env.DB.prepare("SELECT count(*) AS n FROM players WHERE github_id = ?").bind(githubId).first();
      expect(players.n, `round ${round}`).toBe(0);
    }
  });

  it("refuses sign-up from a session that outlived its account's deletion", async () => {
    const { cookie } = await signUp(6501, "Lamarr");
    await call("/api/account", { method: "DELETE", cookie });
    const token = "outlived-session-token";
    const tokenHash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    await env.DB.prepare(
      "INSERT INTO sessions (token_sha256, github_id, created_at, expires_at) VALUES (?, 6501, ?, '2099-01-01T00:00:00.000Z')",
    )
      .bind(tokenHash, deletedAt)
      .run();

    const response = await register(`session=${token}`, "Lamarr Again");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "account_deleted" });
    const players = await env.DB.prepare("SELECT count(*) AS n FROM players WHERE github_id = 6501").first();
    expect(players.n).toBe(0);
  });
});
