import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchCron, dispatchDue, dueRuns, lockStampCron, schedule } from "../src/dispatch.js";
import worker from "../src/index.js";
import wrangler from "../wrangler.toml?raw";

afterEach(() => vi.restoreAllMocks());

const at = (iso) => Date.parse(iso);
const names = (iso, cron = dispatchCron) =>
  dueRuns(cron, at(iso)).map(({ workflow, inputs }) => (inputs.job ? `${workflow}:${inputs.job}` : workflow));

describe("the schedule table", () => {
  it("is the cron list of wrangler.toml after the lock stamp cron", () => {
    const crons = wrangler.match(/crons\s*=\s*\[(.*?)\]/s)[1].match(/"[^"]+"/g).map((c) => c.slice(1, -1));
    expect(crons).toEqual([lockStampCron, ...new Set(schedule.map((row) => row.cron))]);
  });

  it("starts nothing on the lock stamp cron", () => {
    expect(names("2026-11-30T04:00:00Z", lockStampCron)).toEqual([]);
    expect(names("2026-11-30T04:05:00Z", lockStampCron)).toEqual([]);
  });

  it("opens the Turn hourly at :05 on Monday 04:05 to 12:05 and not around it", () => {
    expect(names("2026-11-30T04:05:00Z")).toEqual(["game-turn.yml"]);
    expect(names("2026-11-30T12:05:00Z")).toEqual(["game-turn.yml"]);
    expect(names("2026-11-30T03:05:00Z")).toEqual([]);
    expect(names("2026-11-30T13:05:00Z")).toEqual([]);
    expect(names("2026-12-01T04:05:00Z")).toEqual([]);
  });

  it("commits the Lock every 20 minutes on Monday 04:00 to 12:59, and the last slot is 12:40", () => {
    expect(names("2026-11-30T04:00:00Z")).toEqual(["game-lock.yml:commit"]);
    expect(names("2026-11-30T04:20:00Z")).toEqual(["game-lock.yml:commit"]);
    expect(names("2026-11-30T12:40:00Z")).toContain("game-lock.yml:commit");
    expect(names("2026-11-30T12:59:00Z")).toEqual([]);
    expect(names("2026-11-30T13:00:00Z")).toEqual([]);
    expect(names("2026-11-30T13:20:00Z")).toEqual([]);
    expect(names("2026-12-01T04:00:00Z")).toEqual([]);
  });

  it("upgrades the proofs every hour at :35 on every day", () => {
    expect(names("2026-11-30T04:35:00Z")).toEqual(["game-lock.yml:upgrade"]);
    expect(names("2026-12-01T16:35:00Z")).toEqual(["game-lock.yml:upgrade"]);
    expect(names("2026-12-02T00:35:00Z")).toEqual(["game-lock.yml:upgrade"]);
  });

  it("starts the watchdog every hour at :50 on every day, and nowhere else", () => {
    expect(names("2026-11-30T00:50:00Z")).toEqual(["game-watchdog.yml"]);
    expect(names("2026-12-01T12:50:00Z")).toEqual(["game-watchdog.yml"]);
    expect(names("2026-12-02T23:50:00Z")).toEqual(["game-watchdog.yml"]);
    expect(names("2026-11-30T12:49:00Z")).toEqual([]);
    expect(names("2026-11-30T12:51:00Z")).toEqual([]);
    expect(names("2026-12-01T12:45:00Z")).toEqual([]);
    expect(names("2026-12-01T12:55:00Z")).toEqual(["game-prints.yml"]);
    const day = Date.parse("2026-12-01T00:00:00Z");
    const slots = Array.from({ length: 288 }, (_, i) => day + i * 300_000);
    const due = slots.filter((t) => dueRuns(dispatchCron, t).some((run) => run.workflow === "game-watchdog.yml"));
    expect(due).toHaveLength(24);
  });

  it("polls Prints every 15 minutes from 12:00 to 16:59 and hourly outside, on a Tuesday", () => {
    expect(names("2026-12-01T12:10:00Z")).toEqual(["game-prints.yml"]);
    expect(names("2026-12-01T12:25:00Z")).toEqual(["game-prints.yml"]);
    expect(names("2026-12-01T16:55:00Z")).toEqual(["game-prints.yml"]);
    expect(names("2026-12-01T12:15:00Z")).toEqual([]);
    expect(names("2026-12-01T17:00:00Z")).toEqual([]);
    expect(names("2026-12-01T17:10:00Z")).toEqual(["game-prints.yml"]);
    expect(names("2026-12-01T11:10:00Z")).toEqual(["game-prints.yml"]);
    expect(names("2026-12-01T11:25:00Z")).toEqual([]);
    expect(names("2026-12-01T00:10:00Z")).toEqual(["game-prints.yml"]);
  });

  it("runs 15-minute Prints polling 20 times in the window and 19 hourly slots outside it", () => {
    const day = Date.parse("2026-12-01T00:00:00Z");
    const slots = Array.from({ length: 288 }, (_, i) => day + i * 300_000);
    const prints = slots.filter((t) => dueRuns(dispatchCron, t).some((run) => run.workflow === "game-prints.yml"));
    expect(prints).toHaveLength(5 * 4 + 19);
  });

  it("never holds two runs of the same slot besides Monday 12:40", () => {
    const monday = Date.parse("2026-11-30T00:00:00Z");
    const crowded = Array.from({ length: 288 }, (_, i) => monday + i * 300_000).filter(
      (t) => dueRuns(dispatchCron, t).length > 1,
    );
    expect(crowded.map((t) => new Date(t).toISOString())).toEqual(["2026-11-30T12:40:00.000Z"]);
  });
});

function fakeGithub(answer = () => new Response(null, { status: 204 })) {
  const calls = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    calls.push({
      url: request.url,
      method: request.method,
      authorization: request.headers.get("authorization"),
      version: request.headers.get("x-github-api-version"),
      agent: request.headers.get("user-agent"),
      body: JSON.parse(await request.text()),
    });
    return answer(calls.length - 1);
  });
  return calls;
}

const withToken = { ...env, GITHUB_DISPATCH_TOKEN: "t0ken" };
const mondayLockAndPrints = Date.parse("2026-11-30T12:40:00Z");

describe("dispatching", () => {
  it("posts one dispatch for the Turn with the tick input and the token", async () => {
    const calls = fakeGithub();
    await dispatchDue(withToken, dispatchCron, at("2026-11-30T05:05:00Z"));
    expect(calls).toEqual([
      {
        url: "https://api.github.com/repos/ailabhq/us-game/actions/workflows/game-turn.yml/dispatches",
        method: "POST",
        authorization: "Bearer t0ken",
        version: "2022-11-28",
        agent: "us-game-worker",
        body: { ref: "main", inputs: { tick: "true" } },
      },
    ]);
  });

  it("posts the watchdog dispatch with the tick input and nothing else", async () => {
    const calls = fakeGithub();
    await dispatchDue(withToken, dispatchCron, at("2026-12-02T03:50:00Z"));
    expect(calls.map((c) => [c.url.split("/workflows/")[1], c.body])).toEqual([
      ["game-watchdog.yml/dispatches", { ref: "main", inputs: { tick: "true" } }],
    ]);
  });

  it("names the Lock job in the inputs", async () => {
    const calls = fakeGithub();
    await dispatchDue(withToken, dispatchCron, at("2026-11-30T05:00:00Z"));
    expect(calls.map((c) => c.body)).toEqual([{ ref: "main", inputs: { tick: "true", job: "commit" } }]);
  });

  it("calls GITHUB_API_URL when set", async () => {
    const calls = fakeGithub();
    await dispatchDue({ ...withToken, GITHUB_API_URL: "http://127.0.0.1:9/" }, dispatchCron, at("2026-11-30T05:05:00Z"));
    expect(calls[0].url).toBe("http://127.0.0.1:9/repos/ailabhq/us-game/actions/workflows/game-turn.yml/dispatches");
  });

  it("does not call GitHub when nothing is due", async () => {
    const calls = fakeGithub();
    await dispatchDue({ ...env, GITHUB_DISPATCH_TOKEN: undefined }, dispatchCron, at("2026-12-01T12:15:00Z"));
    expect(calls).toEqual([]);
  });

  it.each([403, 404, 422, 500, 200])("throws on %i, which is not 204", async (status) => {
    fakeGithub(() => new Response("nope", { status }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(dispatchDue(withToken, dispatchCron, at("2026-11-30T05:05:00Z"))).rejects.toThrow(
      new RegExp(`game-turn.yml dispatch answered ${status}: nope`),
    );
  });

  it("tries the rest after a failure, then throws", async () => {
    const calls = fakeGithub((i) => i === 0 ? new Response("boom", { status: 500 }) : new Response(null, { status: 204 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(dispatchDue(withToken, dispatchCron, mondayLockAndPrints)).rejects.toThrow(/1 of 2 dispatches failed/);
    expect(calls.map((c) => c.url.split("/workflows/")[1])).toEqual(["game-prints.yml/dispatches", "game-lock.yml/dispatches"]);
  });

  it("throws, and calls nothing, when the token is missing", async () => {
    const calls = fakeGithub();
    await expect(dispatchDue({ ...env, GITHUB_DISPATCH_TOKEN: "" }, dispatchCron, at("2026-11-30T05:05:00Z"))).rejects.toThrow(
      /GITHUB_DISPATCH_TOKEN is not set, so game-turn.yml was not dispatched/,
    );
    expect(calls).toEqual([]);
  });

  it("throws when GitHub cannot be reached, after the rest ran", async () => {
    const calls = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      calls.push(String(input));
      if (calls.length === 1) throw new TypeError("network down");
      return new Response(null, { status: 204 });
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(dispatchDue(withToken, dispatchCron, mondayLockAndPrints)).rejects.toThrow(/network down/);
    expect(calls).toHaveLength(2);
  });
});

describe("the scheduled handler", () => {
  it("dispatches on the dispatch cron and does not stamp", async () => {
    const calls = fakeGithub();
    const stamp = vi.spyOn(env.DB, "prepare");
    await worker.scheduled({ cron: dispatchCron, scheduledTime: at("2026-11-30T05:05:00Z") }, withToken, {});
    expect(calls).toHaveLength(1);
    expect(stamp).not.toHaveBeenCalled();
  });

  it("stamps on the lock stamp cron and dispatches nothing", async () => {
    const calls = fakeGithub();
    const stamp = vi.spyOn(env.DB, "prepare");
    await worker.scheduled({ cron: lockStampCron, scheduledTime: at("2026-11-30T05:05:00Z") }, withToken, {});
    expect(calls).toEqual([]);
    expect(stamp).toHaveBeenCalledOnce();
  });

  it("throws on a cron it does not know", async () => {
    await expect(worker.scheduled({ cron: "1 1 * * *", scheduledTime: 0 }, withToken, {})).rejects.toThrow(/no job for cron/);
  });
});
