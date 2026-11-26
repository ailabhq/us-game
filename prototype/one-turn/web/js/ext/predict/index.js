// PROTOTYPE (fnefh/us-game#10 "Prototype: one turn on the map"): throwaway, never merge.
// Three variants of one Turn on the usaciv map, switchable via ?variant=A|B|C and the floating bar:
//   A Ledger: left-dock checklist grouped by Release, typed low / median / high
//   B Board: no dock; markers on the map, a popover with a drag-on number line
//   C Turn sheet: right dock, one Question per screen, chart input, then a "Release week" timeline
// Shared: the Turn packet (same file Agents read), a stubbed Worker API, the sim clock, the map impact overlay and
// the "My record" lens. Mode "predict", hash key #predict, top-bar button "Predict".
import { loadTurn, createStore } from "./core.js";
import { createMap } from "./map.js";
import { mountSwitcher } from "./switcher.js";
import * as A from "./variantA.js";
import * as B from "./variantB.js";
import * as C from "./variantC.js";

const VARIANTS = { A, B, C };

function injectCss() {
  const l = document.createElement("link");
  l.rel = "stylesheet";
  l.href = new URL("./predict.css", import.meta.url).href;
  document.head.appendChild(l);
}

export async function install(app) {
  injectCss();
  const store = createStore(await loadTurn());
  const map = createMap(app, store);
  map.install();
  window.__predict = { store, map }; // poke from the console

  const params = new URLSearchParams(location.search);
  let variant = VARIANTS[params.get("variant")] ? params.get("variant") : "A";
  let view = null;

  const mountView = () => { view = VARIANTS[variant].mount({ app, store, map }); };
  const unmountView = () => { view?.destroy(); view = null; };

  const btn = app.ui.addTopButton({
    id: "btn-predict", icon: "🎯", label: "Predict", title: "Predict: this week's Turn",
    onClick: () => app.setMode(app.mode === "predict" ? null : "predict", {}),
  });
  app.on("mode", ({ name }) => btn?.setAttribute("aria-pressed", String(name === "predict")));
  app.registerMode("predict", {
    enter() { if (!view) mountView(); },
    exit() { unmountView(); },
    onEscape() { return view?.onEscape?.() === true; },
  });
  app.hash.register("predict", {
    get: () => (app.mode === "predict" ? "1" : null),
    set: (v) => (v ? app.mode !== "predict" && app.setMode("predict", {}) : app.mode === "predict" && app.setMode(null)),
  });

  mountSwitcher({
    variants: VARIANTS, current: variant, store,
    onVariant(v) {
      variant = v;
      const u = new URL(location.href);
      u.searchParams.set("variant", v);
      history.replaceState(history.state, "", u);
      if (app.mode === "predict") { unmountView(); mountView(); } else app.setMode("predict", {});
    },
  });
  if (!app.mode) app.setMode("predict", {});
}
