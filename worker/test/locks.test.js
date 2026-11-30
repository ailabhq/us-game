import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { call, newAgent, sha256Hex, signUp, syncQuestions } from "./helpers.js";

const otsMagic = [
  0x00, 0x4f, 0x70, 0x65, 0x6e, 0x54, 0x69, 0x6d, 0x65, 0x73, 0x74, 0x61, 0x6d, 0x70, 0x73, 0x00, 0x00, 0x50, 0x72,
  0x6f, 0x6f, 0x66, 0x00, 0xbf, 0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94,
];
const pendingTag = [0x83, 0xdf, 0xe3, 0x0d, 0x2e, 0xf9, 0x0c, 0x8e];
const calendars = [
  "https://a.pool.opentimestamps.org",
  "https://ots.btc.catallaxy.com",
  "https://b.pool.opentimestamps.org",
  "https://a.pool.eternitywall.com",
];

function pendingAnswer(calendar, nonce) {
  const uri = [...new TextEncoder().encode(calendar)];
  return Uint8Array.from([0xf0, 4, ...nonce, 0x08, 0x00, ...pendingTag, uri.length + 1, uri.length, ...uri]);
}

function mockCalendars(answer = (calendar, i) => new Response(pendingAnswer(calendar, [i, i, i, i]))) {
  const posts = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const calendar = request.url.replace(/\/digest$/, "");
    const body = new Uint8Array(await request.arrayBuffer());
    posts.push({ calendar, method: request.method, body });
    return answer(calendar, calendars.indexOf(calendar), body);
  });
  return posts;
}

afterEach(() => vi.restoreAllMocks());

function runScheduled(at) {
  return worker.scheduled({ scheduledTime: Date.parse(at), cron: "*/5 4-6 * * MON" }, env, {});
}

function getLock(name, kind, { at, cookie } = {}) {
  return call(`/api/locks/${name}/${kind}`, { cookie, headers: at ? { "X-Dev-Now": at } : {} });
}

function put(question, body, { token, cookie, at }) {
  const headers = { "X-Dev-Now": at };
  if (token) headers.Authorization = `Bearer ${token}`;
  return call(`/api/forecasts/${question}`, { method: "PUT", body, cookie, headers });
}

async function stampRow(lockAt) {
  return env.DB.prepare("SELECT digest, pending_ots, stamped_at FROM lock_stamps WHERE lock_at = ?").bind(lockAt).first();
}

async function sha256Bytes(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

describe("GET /api/locks/<lock>/dump", () => {
  const lockAt = "2027-03-01T05:00:00.000Z";
  const lock = "20270301T0500Z";
  const gas = "EIA-CA/2027-03-02";
  const claims = "CLAIMS-OH/2027-02-27";
  const signUpAt = "2027-02-20T00:00:00.000Z";

  it("is hidden before lock_at from everyone and served from lock_at on", async () => {
    await syncQuestions([{ id: gas, turn: "2027-W09", lock_at: lockAt }], { at: "2027-02-22T06:00:00.000Z" });
    const { cookie } = await signUp(10101, "Peeker", { at: signUpAt });
    expect((await getLock(lock, "dump", { at: "2027-03-01T04:59:59.999Z" })).status).toBe(404);
    expect((await getLock(lock, "dump", { at: "2027-03-01T04:59:59.999Z", cookie })).status).toBe(404);
    expect((await getLock(lock, "ots", { at: "2027-03-01T04:59:59.999Z" })).status).toBe(404);
    const served = await getLock(lock, "dump", { at: lockAt });
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
  });

  it("answers 404 for a lock name that is malformed or holds no Question", async () => {
    for (const name of ["2027-03-01T05:00Z", "20270301T0500", "20270230T0500Z", "20270301T0501Z"]) {
      expect([name, (await getLock(name, "dump", { at: "2027-06-01T00:00:00.000Z" })).status]).toEqual([name, 404]);
    }
  });

  it("publishes each Player's last version at Lock, sorted, without tombstones, the same bytes on every call", async () => {
    const before = "2027-02-25T12:00:00.000Z";
    await syncQuestions(
      [
        { id: gas, turn: "2027-W09", lock_at: lockAt },
        { id: claims, turn: "2027-W09", lock_at: lockAt },
      ],
      { at: "2027-02-22T06:00:00.000Z" },
    );
    const owner = await signUp(10102, "Writer", { at: signUpAt });
    const { agent, token } = await newAgent(owner.cookie, "Dumper");
    const withdrawn = await signUp(10103, "Withdrawn", { at: signUpAt });
    await put(gas, { low: 2.4, median: 2.5, high: 2.6, model: "m1" }, { token, at: before });
    const last = await (
      await put(gas, { low: 2.45, median: 2.5, high: 2.55, model: "m2", rationale: "Futures \"down\"" }, { token, at: "2027-02-28T23:00:00.000Z" })
    ).json();
    await put(claims, { low: 900, median: 1000, high: 1100 }, { cookie: owner.cookie, at: before });
    await put(gas, { low: 1, median: 2, high: 3 }, { cookie: withdrawn.cookie, at: before });
    await call(`/api/forecasts/${gas}`, { method: "DELETE", cookie: withdrawn.cookie, headers: { "X-Dev-Now": before } });

    const first = await (await getLock(lock, "dump", { at: lockAt })).text();
    const second = await (await getLock(lock, "dump", { at: "2027-03-08T00:00:00.000Z" })).text();
    expect(second).toBe(first);
    expect(first.endsWith("}\n")).toBe(true);
    const dump = JSON.parse(first);
    expect(Object.keys(dump)).toEqual(["forecasts", "lock_at", "questions"]);
    expect(dump.lock_at).toBe(lockAt);
    expect(dump.questions).toEqual([claims, gas]);
    expect(dump.forecasts.map((f) => [f.question, f.player, f.version])).toEqual([
      [claims, owner.player.id, 1],
      [gas, agent.id, 2],
    ]);
    const published = dump.forecasts[1];
    expect(Object.keys(published)).toEqual([
      "high",
      "low",
      "median",
      "model",
      "player",
      "question",
      "rationale",
      "receipt",
      "server_time",
      "version",
    ]);
    const { receipt, server_time: serverTime, ...forecast } = published;
    expect(receipt).toBe(last.receipt);
    expect(receipt).toBe(await sha256Hex(`${JSON.stringify(forecast)}\n${serverTime}`));
    expect(first).not.toContain(withdrawn.player.id);
    expect(first).not.toContain("Writer");

    const deleted = await call("/api/account", {
      method: "DELETE",
      cookie: owner.cookie,
      headers: { "X-Dev-Now": "2027-03-02T00:00:00.000Z" },
    });
    expect(deleted.status).toBe(204);
    expect(await (await getLock(lock, "dump", { at: "2027-03-02T00:00:00.000Z" })).text()).toBe(first);
  });

  it("publishes an Agent's last version written before it retired, whenever it retired", async () => {
    const lockAt2 = "2027-03-08T05:00:00.000Z";
    const question = "EIA-TX/2027-03-09";
    await syncQuestions([{ id: question, turn: "2027-W10", lock_at: lockAt2 }], { at: "2027-03-01T06:00:00.000Z" });
    const owner = await signUp(10104, "Retirer", { at: signUpAt });
    const early = await newAgent(owner.cookie, "Early");
    const late = await newAgent(owner.cookie, "Late");
    for (const { token } of [early, late]) {
      await put(question, { low: 1, median: 2, high: 3, model: "m" }, { token, at: "2027-03-02T00:00:00.000Z" });
    }
    const retire = (agent, at) =>
      call(`/api/agents/${agent.id}/retire`, { method: "POST", cookie: owner.cookie, headers: { "X-Dev-Now": at } });
    await retire(early.agent, "2027-03-05T00:00:00.000Z");
    await retire(late.agent, lockAt2);
    const tooLate = await put(question, { low: 5, median: 6, high: 7, model: "m" }, { token: early.token, at: "2027-03-06T00:00:00.000Z" });
    expect(tooLate.status).toBe(401);
    const dump = JSON.parse(await (await getLock("20270308T0500Z", "dump", { at: lockAt2 })).text());
    expect(dump.forecasts.map((f) => [f.player, f.low])).toEqual(
      [
        [early.agent.id, 1],
        [late.agent.id, 1],
      ].sort(),
    );
  });

  it("puts a postponed Question into the dump of the Lock where it closes", async () => {
    const question = "EIA-WA/2027-03-16";
    await syncQuestions([{ id: question, turn: "2027-W11", lock_at: "2027-03-15T04:00:00.000Z" }], {
      at: "2027-03-08T06:00:00.000Z",
    });
    const { cookie } = await signUp(10105, "Patient", { at: signUpAt });
    await put(question, { low: 1, median: 2, high: 3 }, { cookie, at: "2027-03-09T00:00:00.000Z" });
    await syncQuestions([{ id: question, turn: "2027-W12", lock_at: "2027-03-22T04:00:00.000Z" }], {
      at: "2027-03-10T00:00:00.000Z",
    });
    expect((await getLock("20270315T0400Z", "dump", { at: "2027-03-16T00:00:00.000Z" })).status).toBe(404);
    const later = await put(question, { low: 2, median: 3, high: 4 }, { cookie, at: "2027-03-16T00:00:00.000Z" });
    expect(later.status).toBe(200);
    const dump = JSON.parse(await (await getLock("20270322T0400Z", "dump", { at: "2027-03-22T04:00:00.000Z" })).text());
    expect(dump.questions).toEqual([question]);
    expect(dump.forecasts.map((f) => [f.version, f.low])).toEqual([[2, 2]]);
  });
});

describe("scheduled stamp", () => {
  const lockAt = "2026-01-05T05:00:00.000Z";
  const lock = "20260105T0500Z";
  const question = "EIA-NY/2026-01-06";

  it("waits a minute past lock_at, then stamps the sha256 of the dump on every calendar", async () => {
    await syncQuestions([{ id: question, turn: "2026-W02", lock_at: lockAt }], { at: "2025-12-29T06:00:00.000Z" });
    const { cookie } = await signUp(10201, "Stamped");
    await put(question, { low: 3, median: 3.1, high: 3.2 }, { cookie, at: "2026-01-01T00:00:00.000Z" });

    const posts = mockCalendars();
    await runScheduled("2026-01-05T05:00:30.000Z");
    expect(posts).toEqual([]);
    expect(await stampRow(lockAt)).toBeNull();

    await runScheduled("2026-01-05T05:05:00.000Z");
    const dump = await (await getLock(lock, "dump", { at: "2026-01-05T05:05:00.000Z" })).text();
    const digest = await sha256Bytes(dump);
    expect(posts.map((p) => [p.calendar, p.method])).toEqual(calendars.map((c) => [c, "POST"]));
    for (const post of posts) expect(post.body).toEqual(digest);

    const row = await stampRow(lockAt);
    expect(row.digest).toBe(await sha256Hex(dump));
    expect(row.stamped_at).toBe("2026-01-05T05:05:00.000Z");

    const ots = new Uint8Array(await (await getLock(lock, "ots", { at: "2026-01-05T05:05:00.000Z" })).arrayBuffer());
    expect([...ots.subarray(0, 31)]).toEqual(otsMagic);
    expect([...ots.subarray(31, 33)]).toEqual([0x01, 0x08]);
    expect([...ots.subarray(33, 65)]).toEqual([...digest]);
    const branches = calendars.map((c, i) => [...pendingAnswer(c, [i, i, i, i])]);
    expect([...ots.subarray(65)]).toEqual([
      0xff,
      ...branches[0],
      0xff,
      ...branches[1],
      0xff,
      ...branches[2],
      ...branches[3],
    ]);
    expect([...new Uint8Array(row.pending_ots)]).toEqual([...ots]);
  });

  it("sends nothing and changes nothing on a second run", async () => {
    const before = await stampRow(lockAt);
    const posts = mockCalendars();
    await runScheduled("2026-01-05T05:10:00.000Z");
    expect(posts).toEqual([]);
    expect(await stampRow(lockAt)).toEqual(before);
  });

  it("stores nothing until two calendars answer with a valid timestamp, then stamps on a later run", async () => {
    const lockAt2 = "2026-01-12T05:00:00.000Z";
    await syncQuestions([{ id: "EIA-NJ/2026-01-13", turn: "2026-W03", lock_at: lockAt2 }], {
      at: "2026-01-05T06:00:00.000Z",
    });
    const junk = [
      new Response("<html>busy</html>"),
      new Response(Uint8Array.from([0xf0, 4, 1, 2, 3, 4])),
      new Response(Uint8Array.from([...pendingAnswer("x", [1, 1, 1, 1]), 0x00])),
      new Response("unavailable", { status: 503 }),
    ];
    mockCalendars((calendar, i) => (i === 0 ? new Response(pendingAnswer(calendar, [9, 9, 9, 9])) : junk[i]));
    await expect(runScheduled("2026-01-12T05:05:00.000Z")).rejects.toThrow(/fewer than 2 calendars/);
    expect(await stampRow(lockAt2)).toBeNull();

    vi.restoreAllMocks();
    mockCalendars((calendar, i) =>
      i < 2 ? new Response(pendingAnswer(calendar, [i, i, i, i])) : Promise.reject(new TypeError("network")),
    );
    await runScheduled("2026-01-12T05:10:00.000Z");
    const ots = new Uint8Array((await stampRow(lockAt2)).pending_ots);
    expect([...ots.subarray(65)]).toEqual([
      0xff,
      ...pendingAnswer(calendars[0], [0, 0, 0, 0]),
      ...pendingAnswer(calendars[1], [1, 1, 1, 1]),
    ]);
  });

  it("drops replies the reference ots client rejects before counting the two it needs", async () => {
    const lockAt3 = "2026-01-19T05:00:00.000Z";
    await syncQuestions([{ id: "EIA-PA/2026-01-20", turn: "2026-W04", lock_at: lockAt3 }], {
      at: "2026-01-12T06:00:00.000Z",
    });
    const varuint = (n) => (n < 0x80 ? [n] : [(n & 0x7f) | 0x80, ...varuint(Math.floor(n / 0x80))]);
    const withAppend = (length) => {
      const tail = pendingAnswer("https://c.example", [0, 0, 0, 0]).subarray(6);
      return Uint8Array.from([0xf0, ...varuint(length), ...new Uint8Array(length), ...tail]);
    };
    const badUri = [...new TextEncoder().encode("https://c.example/?x=1")];
    const rejected = {
      bigappend: withAppend(5000),
      baduri: Uint8Array.from([0x08, 0x00, ...pendingTag, badUri.length + 1, badUri.length, ...badUri]),
      huge: withAppend(3000000),
    };
    const modes = [null, "bigappend", "baduri", "huge"];
    mockCalendars((calendar, i) =>
      new Response(modes[i] ? rejected[modes[i]] : pendingAnswer(calendar, [i, i, i, i])),
    );
    await expect(runScheduled("2026-01-19T05:05:00.000Z")).rejects.toThrow(/fewer than 2 calendars/);
    expect(await stampRow(lockAt3)).toBeNull();

    vi.restoreAllMocks();
    const nextModes = [null, null, "bigappend", "baduri"];
    mockCalendars((calendar, i) =>
      new Response(nextModes[i] ? rejected[nextModes[i]] : pendingAnswer(calendar, [i, i, i, i])),
    );
    await runScheduled("2026-01-19T05:10:00.000Z");
    const ots = new Uint8Array((await stampRow(lockAt3)).pending_ots);
    expect([...ots.subarray(65)]).toEqual([
      0xff,
      ...pendingAnswer(calendars[0], [0, 0, 0, 0]),
      ...pendingAnswer(calendars[1], [1, 1, 1, 1]),
    ]);
  });

  it("accepts a reply at the client's limits: a 4,096-byte result and a 1,000-byte URI", async () => {
    const lockAt4 = "2026-01-26T05:00:00.000Z";
    await syncQuestions([{ id: "EIA-MI/2026-01-27", turn: "2026-W05", lock_at: lockAt4 }], {
      at: "2026-01-19T06:00:00.000Z",
    });
    const varuint = (n) => (n < 0x80 ? [n] : [(n & 0x7f) | 0x80, ...varuint(Math.floor(n / 0x80))]);
    const uri = [...new TextEncoder().encode(`https://${"a".repeat(992)}`)];
    const payload = [...varuint(uri.length), ...uri];
    const atLimit = (i) =>
      Uint8Array.from([
        0xf0,
        ...varuint(4064),
        ...new Uint8Array(4064).fill(i + 1),
        0x08,
        0x00,
        ...pendingTag,
        ...varuint(payload.length),
        ...payload,
      ]);
    mockCalendars((calendar, i) => new Response(atLimit(i)));
    await runScheduled("2026-01-26T05:05:00.000Z");
    const ots = new Uint8Array((await stampRow(lockAt4)).pending_ots);
    expect([...ots.subarray(65)]).toEqual([
      0xff,
      ...atLimit(0),
      0xff,
      ...atLimit(1),
      0xff,
      ...atLimit(2),
      ...atLimit(3),
    ]);
  });

  it("drops a reply that repeats an operation under one fork", async () => {
    const lockAt5 = "2026-02-02T05:00:00.000Z";
    await syncQuestions([{ id: "EIA-OR/2026-02-03", turn: "2026-W06", lock_at: lockAt5 }], {
      at: "2026-01-26T06:00:00.000Z",
    });
    const fork = (...branches) => branches.flatMap((branch, i) => (i < branches.length - 1 ? [0xff, ...branch] : branch));
    const append = (bytes) => [0xf0, bytes.length, ...bytes];
    const repeats = [
      fork([0x08, ...pending("https://a.example")], [0x08, ...pending("https://b.example")]),
      fork([...append([65]), 0x08, ...pending("https://a.example")], [...append([65]), 0x02, ...pending("https://a.example")]),
      [...append([1, 2, 3, 4]), ...fork([0x08, ...pending("https://a.example")], [0x08, ...pending("https://b.example")])],
    ];
    for (const [n, repeat] of repeats.entries()) {
      vi.restoreAllMocks();
      mockCalendars((calendar, i) =>
        i === 0
          ? new Response(pendingAnswer(calendar, [0, 0, 0, 0]))
          : i === 1
            ? new Response(Uint8Array.from(repeat))
            : new Response("down", { status: 500 }),
      );
      await expect(runScheduled(`2026-02-02T05:0${5 + n}:00.000Z`), `case ${n}`).rejects.toThrow(/fewer than 2/);
      expect(await stampRow(lockAt5)).toBeNull();
    }
  });

  it("keeps only replies whose leading operations differ from a reply already kept", async () => {
    const lockAt6 = "2026-02-09T05:00:00.000Z";
    await syncQuestions([{ id: "EIA-OK/2026-02-10", turn: "2026-W07", lock_at: lockAt6 }], {
      at: "2026-02-02T06:00:00.000Z",
    });
    const sameLead = (uri) => [0x08, ...pending(uri)];
    const sameNonce = (uri) => [0xf0, 4, 7, 7, 7, 7, 0x08, ...pending(uri)];
    mockCalendars((calendar, i) =>
      new Response(Uint8Array.from([sameLead("https://a.example"), sameLead("https://b.example")][i] ?? []), {
        status: i < 2 ? 200 : 500,
      }),
    );
    await expect(runScheduled("2026-02-09T05:05:00.000Z")).rejects.toThrow(/1 repeated another reply's operation/);
    expect(await stampRow(lockAt6)).toBeNull();

    vi.restoreAllMocks();
    const replies = [sameNonce("https://a.example"), sameNonce("https://b.example"), sameLead("https://c.example"), sameLead("https://d.example")];
    mockCalendars((calendar, i) => new Response(Uint8Array.from(replies[i])));
    await runScheduled("2026-02-09T05:10:00.000Z");
    const ots = new Uint8Array((await stampRow(lockAt6)).pending_ots);
    expect([...ots.subarray(65)]).toEqual([0xff, ...replies[0], ...replies[2]]);
  });

  it("stamps the later Locks when an earlier one fails, reports the failure, and retries only the failed one", async () => {
    const first = "2026-03-02T05:00:00.000Z";
    const second = "2026-03-09T05:00:00.000Z";
    await syncQuestions(
      [
        { id: "EIA-PA/2026-03-03", turn: "2026-W10", lock_at: first },
        { id: "EIA-MI/2026-03-10", turn: "2026-W11", lock_at: second },
      ],
      { at: "2026-02-23T06:00:00.000Z" },
    );
    const at = "2026-03-09T05:05:00.000Z";
    const firstDump = await (await getLock("20260302T0500Z", "dump", { at })).text();
    const firstDigest = await sha256Bytes(firstDump);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    mockCalendars((calendar, i, body) =>
      body.join() === firstDigest.join()
        ? new Response("unavailable", { status: 503 })
        : new Response(pendingAnswer(calendar, [i, i, i, i])),
    );

    await expect(runScheduled(at)).rejects.toThrow(/1 of 2 Locks were not stamped.*2026-03-02T05:00:00.000Z/);
    expect(await stampRow(first)).toBeNull();
    expect(await stampRow(second)).not.toBeNull();
    expect(errors.mock.calls.some((call) => String(call[0]).includes(first))).toBe(true);

    vi.restoreAllMocks();
    const posts = mockCalendars();
    await runScheduled("2026-03-09T05:10:00.000Z");
    expect(await stampRow(first)).not.toBeNull();
    expect(new Set(posts.map((p) => p.body.join()))).toEqual(new Set([firstDigest.join()]));
  });
});

function pending(uri) {
  const bytes = [...new TextEncoder().encode(uri)];
  return [0x00, ...pendingTag, bytes.length + 1, bytes.length, ...bytes];
}
