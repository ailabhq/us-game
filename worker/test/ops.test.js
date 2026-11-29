import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { call, operator, signUp, syncQuestions } from "./helpers.js";

async function storedQuestion(id) {
  return env.DB.prepare("SELECT id, turn, lock_at FROM questions WHERE id = ?").bind(id).first();
}

describe("operator token", () => {
  it("refuses a wrong, missing or differently shaped token on every ops route", async () => {
    const routes = [
      ["/api/ops/questions", "PUT"],
      ["/api/ops/players", "GET"],
      ["/api/ops/versions?player=x", "GET"],
      ["/api/ops/agents", "POST"],
    ];
    const headers = [
      { Authorization: "Bearer test-ops-tokeN" },
      { Authorization: "Bearer test-ops-token-and-more" },
      { Authorization: "test-ops-token" },
      {},
    ];
    for (const [path, method] of routes) {
      for (const sent of headers) {
        const response = await call(path, { method, headers: sent, body: method === "GET" ? undefined : {} });
        expect([path, sent, response.status]).toEqual([path, sent, 401]);
        expect(await response.json()).toEqual({ error: "bad_token" });
      }
    }
  });

  it("refuses every token when OPS_TOKEN is unset", async () => {
    for (const opsToken of [undefined, ""]) {
      const response = await call("/api/ops/players", {
        headers: { Authorization: "Bearer undefined" },
        env: { OPS_TOKEN: opsToken },
      });
      expect([opsToken, response.status]).toEqual([opsToken, 401]);
    }
  });
});

describe("PUT /api/ops/questions", () => {
  it("stores lock_at as ISO 8601 UTC with milliseconds", async () => {
    const response = await syncQuestions([
      { id: "EIA-CA/2026-12-07", turn: "2026-W50", lock_at: "2026-12-07T05:00Z" },
      { id: "EIA-TX/2026-12-07", turn: "2026-W50", lock_at: "2026-12-07T05:00:00Z" },
      { id: "EIA-WA/2026-12-07", turn: "2026-W50", lock_at: "2026-12-07T05:00:00.000Z" },
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changed: ["EIA-CA/2026-12-07", "EIA-TX/2026-12-07", "EIA-WA/2026-12-07"] });
    for (const id of ["EIA-CA/2026-12-07", "EIA-TX/2026-12-07", "EIA-WA/2026-12-07"]) {
      expect((await storedQuestion(id)).lock_at).toBe("2026-12-07T05:00:00.000Z");
    }
  });

  it("changes nothing on a second identical sync, even after Lock", async () => {
    const question = { id: "EIA-NY/2026-12-07", turn: "2026-W50", lock_at: "2026-12-07T05:00:00.000Z" };
    await syncQuestions([question]);
    const again = await syncQuestions([question], { at: "2026-12-08T00:00:00.000Z" });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ changed: [] });
  });

  it("moves lock_at for a postponement before Lock", async () => {
    const id = "EIA-FL/2026-12-07";
    await syncQuestions([{ id, turn: "2026-W50", lock_at: "2026-12-07T05:00:00.000Z" }]);
    const moved = await syncQuestions([{ id, turn: "2026-W51", lock_at: "2026-12-14T05:00:00.000Z" }], {
      at: "2026-12-03T12:00:00.000Z",
    });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toEqual({ changed: [id] });
    expect(await storedQuestion(id)).toEqual({ id, turn: "2026-W51", lock_at: "2026-12-14T05:00:00.000Z" });
  });

  it("refuses to move a Question at or after its Lock, or onto a passed Lock", async () => {
    const id = "EIA-CO/2026-12-07";
    await syncQuestions([{ id, turn: "2026-W50", lock_at: "2026-12-07T05:00:00.000Z" }]);
    const late = await syncQuestions([{ id, turn: "2026-W51", lock_at: "2026-12-14T05:00:00.000Z" }], {
      at: "2026-12-07T05:00:00.000Z",
    });
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({ error: "locked", question: id });

    const backdated = await syncQuestions([
      { id: "EIA-OH/2026-11-30", turn: "2026-W49", lock_at: "2026-11-30T05:00:00.000Z" },
    ]);
    expect(backdated.status).toBe(409);
    expect(await backdated.json()).toEqual({ error: "locked", question: "EIA-OH/2026-11-30" });
    expect(await storedQuestion(id)).toEqual({ id, turn: "2026-W50", lock_at: "2026-12-07T05:00:00.000Z" });
    expect(await storedQuestion("EIA-OH/2026-11-30")).toBeNull();
  });

  it("refuses a malformed Question and writes nothing from that sync", async () => {
    const good = { id: "EIA-MA/2026-12-07", turn: "2026-W50", lock_at: "2026-12-07T05:00:00.000Z" };
    const bad = [
      { ...good, id: "EIA-MA" },
      { ...good, id: "EIA MA/2026-12-07" },
      { ...good, id: "./2026-12-07" },
      { ...good, id: "../2026-12-07" },
      { ...good, id: "EIA-MA/." },
      { ...good, id: "EIA-MA/.." },
      { ...good, turn: "2026-50" },
      { ...good, lock_at: "2026-12-07T00:00:00-05:00" },
      { ...good, lock_at: "2026-12-07T05:00:30Z" },
      { ...good, lock_at: "2026-02-30T05:00Z" },
      { ...good, lock_at: 1796619600000 },
    ];
    for (const question of bad) {
      const response = await syncQuestions([good, question]);
      expect([question, response.status]).toEqual([question, 422]);
    }
    expect((await syncQuestions([good, good])).status).toBe(422);
    expect((await syncQuestions("EIA-MA")).status).toBe(422);
    expect(await storedQuestion(good.id)).toBeNull();
  });

  it("accepts dots inside a Question id segment", async () => {
    const question = { id: "EIA.MA/2026.12", turn: "2026-W50", lock_at: "2026-12-07T05:00:00.000Z" };
    expect(await (await syncQuestions([question])).json()).toEqual({ changed: [question.id] });
  });
});

describe("GET /api/ops/players", () => {
  it("exports every Player by opaque id with kind, owner and operator_run", async () => {
    const { cookie, player } = await signUp(8101, "Noether");
    const created = await call("/api/agents", { method: "POST", cookie, body: { name: "Ring", attested: true } });
    const { agent } = await created.json();
    const response = await call("/api/ops/players", { headers: operator });
    expect(response.status).toBe(200);
    const { players } = await response.json();
    expect(players.map((p) => p.id)).toEqual([player.id, agent.id].sort());
    expect(players.find((p) => p.id === agent.id)).toEqual({
      id: agent.id,
      kind: "agent",
      display_name: "Ring",
      owner_id: player.id,
      operator_run: false,
      created_at: agent.created_at,
      retired_at: null,
      deleted_at: null,
    });
    expect(JSON.stringify(players)).not.toContain("8101");
  });
});

describe("GET /api/ops/versions", () => {
  it("lists every private version of one Player, tombstones included", async () => {
    const question = "EIA-NV/2026-12-07";
    await syncQuestions([{ id: question, turn: "2026-W50", lock_at: "2026-12-07T05:00:00.000Z" }]);
    const { cookie, player } = await signUp(8301, "Reviewed");
    const other = await signUp(8302, "Unreviewed");
    const write = (who, method, body, at) =>
      call(`/api/forecasts/${question}`, { method, cookie: who, body, headers: { "X-Dev-Now": at } });
    await write(cookie, "PUT", { low: 1, median: 2, high: 3, rationale: "first" }, "2026-12-02T00:00:00.000Z");
    await write(cookie, "PUT", { low: 2, median: 2, high: 2 }, "2026-12-03T00:00:00.000Z");
    await write(cookie, "DELETE", undefined, "2026-12-04T00:00:00.000Z");
    await write(other.cookie, "PUT", { low: 5, median: 5, high: 5 }, "2026-12-02T00:00:00.000Z");

    const response = await call(`/api/ops/versions?player=${player.id}`, { headers: operator });
    expect(response.status).toBe(200);
    const { player: listed, versions } = await response.json();
    expect(listed).toBe(player.id);
    expect(versions.map((v) => [v.version, v.low, v.rationale, v.server_time, v.tombstone])).toEqual([
      [1, 1, "first", "2026-12-02T00:00:00.000Z", false],
      [2, 2, null, "2026-12-03T00:00:00.000Z", false],
      [3, null, null, "2026-12-04T00:00:00.000Z", true],
    ]);
    expect((await call("/api/ops/versions", { headers: operator })).status).toBe(422);
  });
});

describe("POST /api/ops/agents", () => {
  it("registers polloi ensemble as an operator-run Agent and shows its token once", async () => {
    const { player } = await signUp(8201, "Operator");
    const response = await call("/api/ops/agents", {
      method: "POST",
      headers: operator,
      body: { owner: player.id, name: "polloi ensemble" },
    });
    expect(response.status).toBe(201);
    const { agent, token } = await response.json();
    expect(agent).toMatchObject({ kind: "agent", display_name: "polloi ensemble", retired_at: null });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = await env.DB.prepare("SELECT owner_id, operator_run FROM players WHERE id = ?").bind(agent.id).first();
    expect(row).toEqual({ owner_id: player.id, operator_run: 1 });
    const session = await call("/api/session", { headers: { Authorization: `Bearer ${token}` } });
    expect((await session.json()).player).toEqual({ id: agent.id, kind: "agent", display_name: "polloi ensemble" });
  });

  it("keeps polloi ensemble from owners and the Baseline names from everyone", async () => {
    const { cookie, player } = await signUp(8202, "Owner");
    const owned = await call("/api/agents", { method: "POST", cookie, body: { name: "Polloi Ensemble", attested: true } });
    expect(owned.status).toBe(409);
    expect(await owned.json()).toEqual({ error: "name_reserved" });
    for (const name of ["Naive", "spread", "Deleted player 1"]) {
      const response = await call("/api/ops/agents", { method: "POST", headers: operator, body: { owner: player.id, name } });
      expect([name, response.status]).toEqual([name, 409]);
    }
  });

  it("refuses an owner that is not a human Player", async () => {
    const { cookie } = await signUp(8203, "Owner2");
    const { agent } = await (
      await call("/api/agents", { method: "POST", cookie, body: { name: "Child", attested: true } })
    ).json();
    for (const owner of [agent.id, "no-such-player", undefined]) {
      const response = await call("/api/ops/agents", { method: "POST", headers: operator, body: { owner, name: "Grandchild" } });
      expect([owner, response.status]).toEqual([owner, 422]);
      expect(await response.json()).toEqual({ error: "bad_owner" });
    }
  });
});
