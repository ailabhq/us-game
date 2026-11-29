import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { call, readSession, register, sessionCookie, signIn, signUp } from "./helpers.js";

describe("GET /api/session", () => {
  it("answers a signed-out visitor with a null Player", async () => {
    const response = await call("/api/session");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"player":null}');
  });

  it("marks a signed-in visitor who has not signed up yet", async () => {
    expect(await readSession(await signIn(5101))).toEqual({ player: null, signed_in: true });
  });

  it("returns the Player and whether it has ever saved a Forecast", async () => {
    const { cookie, player } = await signUp(5102, "Ada");
    expect(await readSession(cookie)).toEqual({
      player: { id: player.id, kind: "human", display_name: "Ada" },
      has_saved_forecast: false,
    });

    await env.DB.batch([
      env.DB.prepare("INSERT INTO questions (id, turn, lock_at) VALUES ('q-5102', '2026-W49', '2026-12-07T05:00:00.000Z')"),
      env.DB.prepare(
        `INSERT INTO forecast_versions (player_id, question_id, version, low, median, high, server_time, receipt)
         VALUES (?, 'q-5102', 1, 1, 2, 3, '2026-12-01T00:00:00.000Z', 'r')`,
      ).bind(player.id),
    ]);
    expect((await readSession(cookie)).has_saved_forecast).toBe(true);
  });

  it("shares one Player across two sessions of one GitHub id", async () => {
    const { cookie: first, player } = await signUp(5103, "Lovelace");
    const second = await signIn(5103);
    expect(second).not.toBe(first);
    expect((await readSession(first)).player.id).toBe(player.id);
    expect((await readSession(second)).player.id).toBe(player.id);
  });

  it("keeps a session for 30 days", async () => {
    const start = Date.parse("2026-11-27T12:00:00.000Z");
    const at = (ms) => ({ headers: { "X-Dev-Now": new Date(ms).toISOString() } });
    const response = await call("/auth/dev?github_id=5104&created_at=2020-01-01T00:00:00Z", at(start));
    const cookie = sessionCookie(response);
    const thirtyDays = 30 * 86400 * 1000;
    expect(await (await call("/api/session", { cookie, ...at(start + thirtyDays - 1) })).json()).toEqual({
      player: null,
      signed_in: true,
    });
    expect(await (await call("/api/session", { cookie, ...at(start + thirtyDays) })).json()).toEqual({ player: null });
  });
});

describe("POST /api/players", () => {
  it("creates a human Player with the name as typed, with runs of spaces collapsed", async () => {
    const cookie = await signIn(5201);
    const response = await register(cookie, "  Ada   Byron  ");
    expect(response.status).toBe(201);
    const { player } = await response.json();
    expect(player).toMatchObject({ kind: "human", display_name: "Ada Byron" });
    const row = await env.DB.prepare("SELECT kind, display_name, github_id FROM players WHERE id = ?")
      .bind(player.id)
      .first();
    expect(row).toEqual({ kind: "human", display_name: "Ada Byron", github_id: 5201 });
  });

  it("refuses a name another Player holds in any case or compatibility form", async () => {
    await signUp(5202, "Turing");
    await signUp(5203, "Straße");
    await signUp(5210, "Alan Turing");
    const taken = [
      [5204, "turing"],
      [5205, "TURING"],
      [5206, "Ｔｕｒｉｎｇ"],
      [5207, "STRASSE"],
      [5208, "strasse"],
      [5211, "alan  turing"],
      [5212, "Alan\u3000Turing"],
    ];
    for (const [githubId, name] of taken) {
      const response = await register(await signIn(githubId), name);
      expect(response.status, name).toBe(409);
      expect(await response.json()).toEqual({ error: "name_taken" });
    }
  });

  it("refuses a live Player's name with an invisible character added", async () => {
    await signUp(5220, "Hypatia");
    const copies = [
      "Hypatia\u034f",
      "Hypatia\ufe0f",
      "\u3164Hypatia",
      "Hyp\u200batia",
      "Hypatia\u2800",
      "\u2800Hypatia",
      "Hypatia\ufeff",
      "\ufeffHypatia",
      "Hyp\ufeffatia",
    ];
    for (const name of copies) {
      const response = await register(await signIn(5221), name);
      expect(response.status, name).toBe(422);
      expect(await response.json()).toEqual({ error: "invalid_name" });
    }
  });

  it("accepts emoji with their presentation selectors, keycaps and joiners", async () => {
    const names = ["Ada ❤️", "Ada ☀️", "Ada ✌️", "Ada 1️⃣", "Ada 👩‍💻", "Ada 👩🏽‍💻", "Ada 🏳️‍🌈"];
    for (const [index, name] of names.entries()) {
      const response = await register(await signIn(5240 + index), name);
      expect(response.status, name).toBe(201);
      expect((await response.json()).player.display_name).toBe(name);
    }
  });

  it("treats a name with and without the emoji presentation selector as one name", async () => {
    await signUp(5250, "Grace ❤️");
    const response = await register(await signIn(5251), "Grace ❤");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "name_taken" });
  });

  it("refuses joiners and selectors outside an emoji", async () => {
    const cookie = await signIn(5260);
    for (const name of ["Ada\u200d", "A\u200dda", "Ada ❤\u200d", "Ada\u200d❤", "Ada ❤\ufe0e", "Naive\ufe0f"]) {
      expect((await register(cookie, name)).status, name).toBe(422);
    }
  });

  it("refuses the reserved names in any case", async () => {
    const cookie = await signIn(5301);
    const reserved = [
      "Naive",
      "naive",
      "SPREAD",
      "polloi ensemble",
      "POLLOI  Ensemble",
      "Deleted player 1",
      "Deleted  player 1",
      "Deleted player9",
      "Deleted playerx",
    ];
    for (const name of reserved) {
      const response = await register(cookie, name);
      expect(response.status, name).toBe(409);
      expect(await response.json()).toEqual({ error: "name_reserved" });
    }
    for (const name of ["Naive\u034f", "Naive\ufe0f", "\u3164Naive"]) {
      expect((await register(cookie, name)).status, name).toBe(422);
    }
    expect((await register(cookie, "Naive Bayes")).status).toBe(201);
  });

  it("refuses an empty, overlong or invisible-character name", async () => {
    const cookie = await signIn(5401);
    for (const name of ["", "   ", "x".repeat(41), "Ada\u200b", "Ada\u0007", 7]) {
      const response = await register(cookie, name);
      expect(response.status, String(name)).toBe(422);
    }
    expect((await call("/api/players", { method: "POST", cookie })).status).toBe(422);
  });

  it("allows one Player per GitHub id", async () => {
    const { cookie } = await signUp(5501, "Noether");
    const response = await register(cookie, "Emmy");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "already_registered" });
  });

  it("needs a session", async () => {
    const response = await call("/api/players", { method: "POST", body: { display_name: "Nobody" } });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "no_session" });
  });
});

describe("cookie-authenticated writes", () => {
  it("refuse another Origin or a non-JSON body and create nothing", async () => {
    const cookie = await signIn(5601);
    const attempts = [
      { Origin: "https://evil.example" },
      { Origin: "null" },
      { Origin: null },
      { "Content-Type": "text/plain" },
      { "Content-Type": null },
    ];
    for (const headers of attempts) {
      const response = await call("/api/players", { method: "POST", cookie, body: { display_name: "Mallory" }, headers });
      expect(response.status, JSON.stringify(headers)).toBe(403);
      expect(await response.json()).toEqual({ error: "forbidden" });
    }
    expect(await readSession(cookie)).toEqual({ player: null, signed_in: true });
  });
});
