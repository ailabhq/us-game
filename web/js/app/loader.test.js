import { test } from "node:test";
import assert from "node:assert/strict";
import { createLoader } from "./loader.js";

const answer = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => {
    if (body === undefined) throw new SyntaxError("Unexpected token < in JSON");
    return body;
  },
});

/** A fetch that answers from `script`, one entry per call: a response, or an Error to throw. It counts its calls. */
function scripted(...script) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push([url, init]);
    const next = script[Math.min(calls.length, script.length) - 1];
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  };
  return { fetchFn, calls };
}

test("an answer with a body is ok, and the value is the parsed body", async () => {
  const { fetchFn } = scripted(answer(200, { a: 1 }));
  assert.deepEqual(await createLoader({ fetchFn }).load("data/x.json"), { status: "ok", value: { a: 1 } });
});

test("a 404 is missing only when the call says the file may be absent, and failed otherwise", async () => {
  const { fetchFn } = scripted(answer(404, undefined));
  const loader = createLoader({ fetchFn });
  assert.deepEqual(await loader.load("data/x.json", { optional: true }), { status: "missing" });
  assert.deepEqual(await loader.load("data/x.json"), { status: "failed", error: "http_404" });
});

test("a 200 that is not JSON is a host's own page: missing for an optional file, failed for a required one", async () => {
  const { fetchFn } = scripted(answer(200, undefined));
  const loader = createLoader({ fetchFn });
  assert.deepEqual(await loader.load("data/x.json", { optional: true }), { status: "missing" });
  assert.deepEqual(await loader.load("data/x.json"), { status: "failed", error: "not_json" });
});

test("a 5xx, a 401 and a dropped connection are failed even when the file is optional, never missing", async () => {
  for (const [what, response, error] of [
    ["a 503", answer(503, undefined), "http_503"],
    ["a 401 with the Worker's code", answer(401, { error: "no_session" }), "no_session"],
    ["a dropped connection", new TypeError("Failed to fetch"), "network"],
  ]) {
    const { fetchFn } = scripted(response);
    assert.deepEqual(await createLoader({ fetchFn }).load("/api/x", { optional: true }), { status: "failed", error }, what);
  }
});

test("a body that breaks off mid-read is failed, not a page that is not JSON", async () => {
  const cut = { ok: true, status: 200, json: async () => { throw new TypeError("terminated"); } };
  const { fetchFn } = scripted(cut);
  assert.deepEqual(await createLoader({ fetchFn }).load("data/x.json", { optional: true }), { status: "failed", error: "network" });
});

test("a request that stalls becomes a failed timeout, and the request is told to stop", async () => {
  let signal;
  const fetchFn = (url, init) => {
    signal = init.signal;
    return new Promise(() => {});
  };
  const loader = createLoader({ fetchFn, timeoutMs: 15 });
  assert.deepEqual(await loader.load("data/x.json", { optional: true }), { status: "failed", error: "timeout" });
  assert.equal(signal.aborted, true);
});

test("a body that stalls after the headers arrived times out too, and a call can set its own ceiling", async () => {
  const stalled = { ok: true, status: 200, json: () => new Promise(() => {}) };
  const { fetchFn } = scripted(stalled);
  const loader = createLoader({ fetchFn, timeoutMs: 60_000 });
  assert.deepEqual(await loader.load("data/x.json", { timeoutMs: 15 }), { status: "failed", error: "timeout" });
});

test("a kept answer is asked for once, ok or missing, and passes init to fetch", async () => {
  const { fetchFn, calls } = scripted(answer(200, { n: 1 }), answer(200, { n: 2 }));
  const loader = createLoader({ fetchFn });
  const first = await loader.load("data/x.json", { keep: true, init: { cache: "no-cache" } });
  const second = await loader.load("data/x.json", { keep: true });
  assert.deepEqual([first, second], [{ status: "ok", value: { n: 1 } }, { status: "ok", value: { n: 1 } }]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].cache, "no-cache");

  const gone = scripted(answer(404, undefined), answer(200, { n: 2 }));
  const absent = createLoader({ fetchFn: gone.fetchFn });
  await absent.load("data/y.json", { keep: true, optional: true });
  assert.deepEqual(await absent.load("data/y.json", { keep: true, optional: true }), { status: "missing" });
  assert.equal(gone.calls.length, 1, "a file known to be absent is not asked for again");
});

test("a kept call that failed is forgotten, so the next call asks again and can succeed", async () => {
  const { fetchFn, calls } = scripted(answer(503, undefined), new TypeError("Failed to fetch"), answer(200, { n: 3 }));
  const loader = createLoader({ fetchFn });
  assert.equal((await loader.load("data/x.json", { keep: true })).status, "failed");
  assert.equal((await loader.load("data/x.json", { keep: true })).status, "failed");
  assert.deepEqual(await loader.load("data/x.json", { keep: true }), { status: "ok", value: { n: 3 } });
  assert.deepEqual(await loader.load("data/x.json", { keep: true }), { status: "ok", value: { n: 3 } });
  assert.equal(calls.length, 3);
});

test("two calls made while one is in flight share the request, and a failure reaches both", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { fetchFn, calls } = scripted(() => gate, answer(200, { n: 1 }));
  const loader = createLoader({ fetchFn });
  const a = loader.load("data/x.json", { keep: true });
  const b = loader.load("data/x.json", { keep: true });
  release(answer(500, undefined));
  assert.deepEqual(await Promise.all([a, b]), [{ status: "failed", error: "http_500" }, { status: "failed", error: "http_500" }]);
  assert.equal(calls.length, 1);
  assert.equal((await loader.load("data/x.json", { keep: true })).status, "ok", "and the next call is a fresh request");
});

test("read gives the value, null for a missing file, and throws for a failure, so the two never look alike", async () => {
  const { fetchFn } = scripted(answer(200, { n: 1 }), answer(404, undefined), answer(500, undefined));
  const loader = createLoader({ fetchFn });
  assert.deepEqual(await loader.read("data/a.json", { optional: true }), { n: 1 });
  assert.equal(await loader.read("data/b.json", { optional: true }), null);
  await assert.rejects(loader.read("data/c.json", { optional: true }), /data\/c\.json: http_500/);
});

test("read of a required file that is missing throws", async () => {
  const { fetchFn } = scripted(answer(404, undefined));
  await assert.rejects(createLoader({ fetchFn }).read("data/world.json"), /http_404/);
});
