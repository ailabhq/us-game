// The Worker API, same origin. This file reads the session and the visitor's saved Forecasts, and builds the
// sign-in link. A host with no Worker answers these paths with a 404 or its own page, which reads as signed out.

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

export function createApi({ fetchFn = (...a) => globalThis.fetch(...a) } = {}) {
  async function getJson(path) {
    try {
      const res = await fetchFn(path, { credentials: "same-origin", headers: { Accept: "application/json" } });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }
  return {
    async session() {
      const body = await getJson("/api/session");
      return body && "player" in body ? parseSession(body) : SIGNED_OUT;
    },
    /** The visitor's last version of each Forecast in the Turn, as {question, low, median, high, version, receipt}. */
    async forecasts(turn) {
      const body = await getJson(`/api/forecasts?turn=${encodeURIComponent(turn)}`);
      return (body?.forecasts ?? []).map((f) => ({
        question: f.question, low: f.low, median: f.median, high: f.high, version: f.version, receipt: f.receipt,
      }));
    },
    /** GitHub sign-in that comes back to `target`, a path with its query and hash. */
    signInUrl(target) {
      return `/auth/github?return=${encodeURIComponent(target)}`;
    },
  };
}
