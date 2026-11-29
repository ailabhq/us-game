// The one way the page reads a JSON file or endpoint. Every answer says which of three things happened, so a caller
// never mistakes "this file is not there" for "the request failed":
//   {status: "ok", value}     the body, parsed
//   {status: "missing"}       a 404, or a 200 that is not JSON (a host answering with its own page), on a call marked
//                             `optional`: the file is allowed to be absent
//   {status: "failed", error} anything else: the request never arrived (`network`), took too long (`timeout`), or the
//                             server refused it. `error` is the Worker's own code when the body carries one, else `http_<status>`.
// A call marked `keep` remembers what it was answered, ok or missing, and a failure is forgotten, so the next call asks
// again. Whoever calls decides what a failure looks like to the visitor.

export const TIMEOUT_MS = 20_000;

/** The Worker's code out of an error body, or `http_<status>` when the body has none. */
async function errorCode(res) {
  try {
    const body = await res.json();
    if (typeof body?.error === "string") return body.error;
  } catch {
    /* a body that is not JSON carries no code */
  }
  return `http_${res.status}`;
}

async function read(fetchFn, url, init, optional, signal) {
  let res;
  try {
    res = await fetchFn(url, { ...init, signal });
  } catch {
    return { status: "failed", error: "network" };
  }
  if (!res.ok) {
    if (res.status === 404 && optional) return { status: "missing" };
    return { status: "failed", error: await errorCode(res) };
  }
  try {
    return { status: "ok", value: await res.json() };
  } catch (err) {
    if (err instanceof SyntaxError) return optional ? { status: "missing" } : { status: "failed", error: "not_json" };
    return { status: "failed", error: "network" };
  }
}

/**
 * `fetchFn` is the fetch to use and `timeoutMs` the default ceiling for one request, its body included. `load` and
 * `read` take `{optional, keep, init, timeoutMs}`: `init` goes to fetch as its options.
 */
export function createLoader({ fetchFn = (...a) => globalThis.fetch(...a), timeoutMs = TIMEOUT_MS } = {}) {
  const kept = new Map(); // url -> Promise of an ok or missing answer, while it is in flight and after

  async function attempt(url, { optional = false, init, timeoutMs: ceiling = timeoutMs }) {
    const controller = new AbortController();
    let timer;
    const stalled = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ status: "failed", error: "timeout" });
      }, ceiling);
    });
    try {
      return await Promise.race([read(fetchFn, url, init, optional, controller.signal), stalled]);
    } finally {
      clearTimeout(timer);
    }
  }

  function load(url, options = {}) {
    if (!options.keep) return attempt(url, options);
    let held = kept.get(url);
    if (!held) {
      held = attempt(url, options).then((answer) => {
        if (answer.status === "failed" && kept.get(url) === held) kept.delete(url);
        return answer;
      });
      kept.set(url, held);
    }
    return held;
  }

  return {
    load,
    /** `load` for a caller that wants the value: null when it is missing, a thrown Error when it failed. */
    async read(url, options) {
      const answer = await load(url, options);
      if (answer.status === "failed") throw new Error(`${url}: ${answer.error}`);
      return answer.status === "ok" ? answer.value : null;
    },
  };
}
