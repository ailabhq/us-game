// The Worker API, same origin. This file reads the session and the visitor's saved Forecasts, saves them, manages the
// visitor's Agents and account, and builds the sign-in link. A host with no Worker answers the session path with a 404 or
// its own page, which reads as signed out. A Worker that does not answer (down, slow, 5xx) is not that: it is an error.
//
// Every call that can fail answers {ok: true, ...} or {ok: false, error}. `error` is the Worker's error code, `network`
// when the request never arrived, `timeout` when it took too long, or `http_<status>` when the answer was not the Worker's
// JSON. Nothing here throws.
import { createLoader } from "../../app/loader.js";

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
  const loader = createLoader({ fetchFn });
  /** A write. The Worker refuses a cookie write that is not JSON, so even a write with no body says so. */
  async function request(method, path, body) {
    try {
      const res = await fetchFn(path, {
        method, credentials: "same-origin", headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      // The Worker answers some writes (sign-out, delete) with an empty body: that is an answer with no body.
      const json = await res.json().catch(() => null);
      if (res.ok) return { ok: true, status: res.status, body: json };
      return { ok: false, status: res.status, error: typeof json?.error === "string" ? json.error : `http_${res.status}` };
    } catch {
      return { ok: false, status: 0, error: "network" };
    }
  }
  /** A read: {ok: true, body} (body null when `optional` and the path is not there), or {ok: false, error}. */
  async function read(path, { optional = false } = {}) {
    const res = await loader.load(path, { optional, init: { credentials: "same-origin", headers: { Accept: "application/json" } } });
    if (res.status === "failed") return { ok: false, error: res.error };
    return { ok: true, body: res.status === "ok" ? res.value : null };
  }

  return {
    /** The session as {ok: true, session} where session is {player, signedIn, hasSavedForecast}. No Worker reads as signed out. */
    async session() {
      const res = await read("/api/session", { optional: true });
      if (!res.ok) return res;
      return { ok: true, session: res.body && "player" in res.body ? parseSession(res.body) : SIGNED_OUT };
    },
    /** The visitor's last version of each Forecast in the Turn: {ok: true, forecasts} of {question, low, median, high, version, receipt}. */
    async forecasts(turn) {
      const res = await read(`/api/forecasts?turn=${encodeURIComponent(turn)}`);
      return res.ok ? { ok: true, forecasts: (res.body?.forecasts ?? []).map(forecastOf) } : res;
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
      const res = await read("/api/agents");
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
      const res = await read(`/api/agents/${encodeURIComponent(id)}/forecasts?turn=${encodeURIComponent(turn)}`);
      return res.ok ? { ok: true, forecasts: (res.body?.forecasts ?? []).map((f) => ({ ...forecastOf(f), model: f.model ?? null })) } : res;
    },
    async deleteAccount() {
      const res = await request("DELETE", "/api/account");
      return res.ok ? { ok: true } : res;
    },
  };
}
