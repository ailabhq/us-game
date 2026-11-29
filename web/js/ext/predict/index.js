// Prediction game extension: the open Turn on the map. A Turn chip in the top bar opens the Turn sheet, a right-hand
// dock that walks the Questions one at a time. Drafts stay on this device. Data comes from data/game/** (data.js)
// and the Worker API (api.js).
//
// install() registers hooks and imports nothing: the loader waits for every install before it emits "extensions", so
// whatever this file imports delays the boot of the whole app. The Turn (turn.js and what it imports: the sheet, the
// chart, the fields) loads after that event.
const HASH_VIEWS = ["city", "state", "view", "advisor", "scenario"];
const SIGNIN_PARAMS = ["signin_error", "joins_at", "signup_name"];

/**
 * What a return from GitHub left in the query: a refusal (`signin_error`, `joins_at`), or the profile name for the
 * sign-up form (`signup_name`). It is read once and taken off the URL, so a reload does not show it again.
 */
function takeSignin() {
  const query = new URLSearchParams(location.search ?? "");
  if (!SIGNIN_PARAMS.some((k) => query.has(k))) return null;
  const signin = { error: query.get("signin_error"), joinsAt: query.get("joins_at"), signupName: query.get("signup_name") };
  for (const k of SIGNIN_PARAMS) query.delete(k);
  const rest = query.toString();
  try {
    history.replaceState(history.state, "", location.pathname + (rest ? `?${rest}` : "") + location.hash);
  } catch {
    /* a sandbox that forbids history writes: the link just keeps its query */
  }
  return signin;
}

export function install(app) {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""));
  // A link that names a mode, a city or a state keeps its view. Any other landing opens the Turn sheet. The path the page
  // was opened on (/t/... or /r/...) is read by the Turn once it has loaded (routes.js), which keeps this file's imports at none.
  const pending = { want: params.get("turn"), landing: false, scenario: params.get("scenario"), signin: takeSignin(), path: location.pathname };
  pending.landing = pending.want === null && !HASH_VIEWS.some((k) => params.has(k));
  let runtime = null; // the Turn, once its module has loaded

  app.hash.register("turn", {
    get: () => (runtime ? runtime.hashValue() : pending.want),
    set(value) {
      if (runtime) runtime.applyHash(value);
      else pending.want = value;
    },
  });

  // Core's hash state keeps only the keys an extension registers, so a #scenario= link needs this to survive the boot.
  app.hash.register("scenario", {
    get: () => (runtime ? runtime.scenarioHash() : pending.scenario),
    set(value) {
      if (runtime) runtime.applyScenario(value);
      else pending.scenario = value;
    },
  });

  // This handler is registered here, ahead of the City view's, so a click on one of the Turn's places reaches it first.
  app.on("mapclick", (ev) => runtime?.mapClick(ev) ?? false);
  app.on("mode", () => runtime?.lostDock());

  app.on("extensions", () => {
    import("./turn.js")
      .then(({ createTurnRuntime }) => {
        runtime = createTurnRuntime(app, pending);
        return runtime.run();
      })
      .catch((err) => {
        pending.want = null;
        pending.scenario = null;
        pending.signin = null;
        console.warn("predict: the Turn did not load", err);
      })
      .finally(() => app.endSplash?.());
  });
}
