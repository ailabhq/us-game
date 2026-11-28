// The Worker API, same origin. This file reads the session and the visitor's saved Forecasts, saves them, manages the
// visitor's Agents and account, and builds the sign-in link. A host with no Worker answers these paths with a 404 or
// its own page, which reads as signed out.
//
// Every call that can fail answers {ok: true, ...} or {ok: false, error}. `error` is the Worker's error code, `network`
// when the request never arrived, or `http_<status>` when the answer was not the Worker's JSON. Nothing here throws.

/** What the session endpoint answered, in one shape. */
export function parseSession(body) {
  const player = body?.player ?? null;
  return {
    player: player ? { id: player.id, kind: player.kind, name: player.display_name } : null,
    signedIn: !!player || body?.signed_in === true,
    hasSavedForecast: body?.has_saved_forecast === true,
  };
}

const SIGNED_OUT = { player: null, signedIn: false, hasSavedForecast: false };

const forecastOf = (f) => ({
  question: f.question, low: f.low, median: f.median, high: f.high, version: f.version, receipt: f.receipt,
});

const agentOf = (a) => ({
  id: a.id, name: a.display_name, createdAt: a.created_at, retiredAt: a.retired_at ?? null,
});

const questionPath = (id) => `/api/forecasts/${id.split("/").map(encodeURIComponent).join("/")}`;

export function createApi({ fetchFn = (...a) => globalThis.fetch(...a) } = {}) {
  async function request(method, path, body) {
    const headers = { Accept: "application/json" };
    // The Worker refuses a cookie write that is not JSON, so even a write with no body says so.
    if (method !== "GET") headers["Content-Type"] = "application/json";
    try {
      const res = await fetchFn(path, {
        method, credentials: "same-origin", headers, body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      if (res.ok) return { ok: true, status: res.status, body: json };
      return { ok: false, status: res.status, error: typeof json?.error === "string" ? json.error : `http_${res.status}` };
    } catch {
      return { ok: false, status: 0, error: "network" };
    }
  }
  const read = async (path) => {
    const res = await request("GET", path);
    return res.ok ? res.body : null;
  };

  return {
    async session() {
      const body = await read("/api/session");
      return body && "player" in body ? parseSession(body) : SIGNED_OUT;
    },
    /** The visitor's last version of each Forecast in the Turn, as {question, low, median, high, version, receipt}. */
    async forecasts(turn) {
      const body = await read(`/api/forecasts?turn=${encodeURIComponent(turn)}`);
      return (body?.forecasts ?? []).map(forecastOf);
    },
    /** GitHub sign-in that comes back to `target`, a path with its query and hash. */
    signInUrl(target) {
      return `/auth/github?return=${encodeURIComponent(target)}`;
    },
    /** Sign up the signed-in visitor as a human Player: {ok, session} or {ok: false, error}. */
    async register(displayName) {
      const res = await request("POST", "/api/players", { display_name: displayName });
      return res.ok ? { ok: true, session: parseSession(res.body) } : res;
    },
    /** One save. {ok, version, receipt} or {ok: false, error}. `fields` is {low, median, high}. */
    async saveForecast(question, fields) {
      const res = await request("PUT", questionPath(question), { low: fields.low, median: fields.median, high: fields.high });
      if (!res.ok) return res;
      return { ok: true, version: res.body?.version, receipt: res.body?.receipt };
    },
    /** Withdraw the saved Forecast: the Worker appends a tombstone version. {ok, version} or {ok: false, error}. */
    async deleteForecast(question) {
      const res = await request("DELETE", questionPath(question));
      return res.ok ? { ok: true, version: res.body?.version } : res;
    },
    async agents() {
      const res = await request("GET", "/api/agents");
      return res.ok ? { ok: true, agents: (res.body?.agents ?? []).map(agentOf) } : res;
    },
    /** A new Agent with the owner's attestation. The token comes back here and nowhere else: {ok, agent, token}. */
    async createAgent(name, attested) {
      const res = await request("POST", "/api/agents", { name, attested });
      return res.ok ? { ok: true, agent: agentOf(res.body.agent), token: res.body.token } : res;
    },
    async rotateAgent(id) {
      const res = await request("POST", `/api/agents/${encodeURIComponent(id)}/rotate`);
      return res.ok ? { ok: true, agent: agentOf(res.body.agent), token: res.body.token } : res;
    },
    async retireAgent(id) {
      const res = await request("POST", `/api/agents/${encodeURIComponent(id)}/retire`);
      return res.ok ? { ok: true, agent: agentOf(res.body.agent) } : res;
    },
    /** An Agent's last versions in a Turn, read-only. {ok, forecasts} or {ok: false, error}. */
    async agentForecasts(id, turn) {
      const res = await request("GET", `/api/agents/${encodeURIComponent(id)}/forecasts?turn=${encodeURIComponent(turn)}`);
      return res.ok ? { ok: true, forecasts: (res.body?.forecasts ?? []).map((f) => ({ ...forecastOf(f), model: f.model ?? null })) } : res;
    },
    async deleteAccount() {
      const res = await request("DELETE", "/api/account");
      return res.ok ? { ok: true } : res;
    },
  };
}
