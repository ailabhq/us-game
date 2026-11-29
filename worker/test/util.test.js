import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { uniqueViolation } from "../src/util.js";

function insertPlayer(id, displayKey, githubId) {
  return env.DB.prepare(
    "INSERT INTO players (id, kind, display_name, display_key, github_id, created_at) VALUES (?, 'human', 'Ada', ?, ?, '2026-12-01T00:00:00.000Z')",
  ).bind(id, displayKey, githubId);
}

async function failure(attempt) {
  try {
    await attempt();
  } catch (error) {
    return error;
  }
  throw new Error("expected the write to fail");
}

describe("uniqueViolation on the errors D1 throws", () => {
  it("names the column that broke, for a single statement and for a batch", async () => {
    await insertPlayer("first", "ada", 1).run();

    const duplicateKey = await failure(() => insertPlayer("second", "ada", 2).run());
    expect(uniqueViolation(duplicateKey, "players.display_key")).toBe(true);
    expect(uniqueViolation(duplicateKey, "players.github_id")).toBe(false);

    const duplicateGithub = await failure(() => insertPlayer("third", "grace", 1).run());
    expect(uniqueViolation(duplicateGithub, "players.github_id")).toBe(true);
    expect(uniqueViolation(duplicateGithub, "players.display_key")).toBe(false);

    const inBatch = await failure(() => env.DB.batch([insertPlayer("fourth", "linus", 3), insertPlayer("fifth", "ada", 4)]));
    expect(uniqueViolation(inBatch, "players.display_key")).toBe(true);
  });

  it("answers for the PRIMARY KEY too, and for none of the other columns", async () => {
    await insertPlayer("same", "turing", 10).run();
    const duplicateId = await failure(() => insertPlayer("same", "hopper", 11).run());
    expect(uniqueViolation(duplicateId, "players.id")).toBe(true);
    expect(uniqueViolation(duplicateId, "players.display_key")).toBe(false);
  });

  it("is false for a constraint that is not a uniqueness one", async () => {
    const notNull = await failure(() =>
      env.DB.prepare("INSERT INTO players (id, kind, display_name, display_key, created_at) VALUES ('x', 'human', 'Ada', NULL, 'now')").run(),
    );
    expect(uniqueViolation(notNull, "players.display_key")).toBe(false);

    const check = await failure(() =>
      env.DB.prepare("INSERT INTO players (id, kind, display_name, display_key, created_at) VALUES ('y', 'robot', 'Ada', 'ada', 'now')").run(),
    );
    expect(uniqueViolation(check, "players.kind")).toBe(false);
  });
});

describe("uniqueViolation on message shapes D1 can carry", () => {
  it("reads the message with or without the SQLite extended code", () => {
    const column = "players.display_key";
    expect(uniqueViolation(new Error("D1_ERROR: UNIQUE constraint failed: players.display_key: SQLITE_CONSTRAINT"), column)).toBe(true);
    expect(
      uniqueViolation(
        new Error("D1_ERROR: UNIQUE constraint failed: players.display_key: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)"),
        column,
      ),
    ).toBe(true);
    expect(uniqueViolation(new Error("UNIQUE constraint failed: players.display_key"), column)).toBe(true);
  });

  it("finds the column in a composite key and in no other", () => {
    const composite = new Error("D1_ERROR: UNIQUE constraint failed: forecast_versions.player_id, forecast_versions.question_id: SQLITE_CONSTRAINT");
    expect(uniqueViolation(composite, "forecast_versions.question_id")).toBe(true);
    expect(uniqueViolation(composite, "forecast_versions.player_id")).toBe(true);
    expect(uniqueViolation(composite, "forecast_versions.version")).toBe(false);
  });

  it("does not match a longer name that starts with the column or a table that ends with it", () => {
    const longer = new Error("D1_ERROR: UNIQUE constraint failed: players.github_id_hash: SQLITE_CONSTRAINT");
    expect(uniqueViolation(longer, "players.github_id")).toBe(false);
    const otherTable = new Error("D1_ERROR: UNIQUE constraint failed: old_players.github_id: SQLITE_CONSTRAINT");
    expect(uniqueViolation(otherTable, "players.github_id")).toBe(false);
  });

  it("is false for anything that is not an Error carrying the message", () => {
    expect(uniqueViolation(undefined, "players.display_key")).toBe(false);
    expect(uniqueViolation(null, "players.display_key")).toBe(false);
    expect(uniqueViolation("UNIQUE constraint failed: players.display_key", "players.display_key")).toBe(false);
    expect(uniqueViolation(new Error("D1_ERROR: no such table: players"), "players.display_key")).toBe(false);
  });
});
