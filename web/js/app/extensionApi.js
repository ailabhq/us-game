// The `app` object handed to ext/*/install(app) and exposed as window.__app. The names here are a stable contract with
// the extensions in ext/ and with the console; docs/DATA_CONTRACTS.md, "Browser extension API", documents them and
// app/api.js builds the parts that have a life of their own (events, modes, the hash, the UI hosts).
import { stateIndex } from "../world.js";
import { invalidateHighlight, highlightBounds } from "../render/overlays.js";
import { Z as LAYER_Z } from "../render/map.js";
import { isMobile } from "./view.js";

/**
 * The two registries extensions add to: static map layers (drawn into the cached map) and overlays (drawn over it).
 * `staticLayers` and `overlays` are the arrays the renderer draws, sorted by z; registering one redraws.
 * deps: {staticLayers, overlays, renderer (app/renderCache.js), requestDraw, app}.
 */
export function createLayerRegistry({ staticLayers, overlays, renderer, requestDraw, app }) {
  function unregisterStaticLayer(idOrLayer) {
    const k = staticLayers.findIndex((x) => x === idOrLayer || x.id === idOrLayer);
    if (k < 0) return false;
    staticLayers.splice(k, 1);
    renderer.dropCache();
    requestDraw();
    return true;
  }
  function registerStaticLayer(l) {
    if (!l || !l.id || typeof l.draw !== "function") throw new Error("registerStaticLayer({id, z, draw(ctx, vp, w, o)})");
    const k = staticLayers.findIndex((x) => x.id === l.id);
    if (k >= 0) staticLayers.splice(k, 1);
    staticLayers.push(l);
    staticLayers.sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
    renderer.dropCache();
    renderer.scheduleWarm();
    requestDraw();
    return () => unregisterStaticLayer(l);
  }
  function registerOverlay(o) {
    if (!o || typeof o.draw !== "function") throw new Error("registerOverlay({id, z, space, draw})");
    const k = overlays.findIndex((x) => x.id === o.id && o.id != null);
    if (k >= 0) overlays.splice(k, 1);
    overlays.push(o);
    overlays.sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
    requestDraw();
    return () => app.unregisterOverlay(o.id ?? o);
  }
  function unregisterOverlay(idOrOverlay) {
    const k = overlays.findIndex((x) => x === idOrOverlay || x.id === idOrOverlay);
    if (k >= 0) overlays.splice(k, 1);
    requestDraw();
  }
  return { registerStaticLayer, unregisterStaticLayer, registerOverlay, unregisterOverlay };
}

/**
 * Fills `app` (created empty first, because the modes and the UI hosts are built from it) and sets window.__app.
 * deps: {model (app/data.js), w, cam, state, session, events, renderer, layers (createLayerRegistry), hit, view,
 * selection, lens, modes, url, ui, loadData, staticLayers, panelEl, panels ({city, state, close}), shareInfo, parts}. `parts` holds search, share,
 * help, reports, pedia, minimap, resBtn.
 */
export function assembleApp(app, {
  model, w, cam, state, session, events, renderer, layers, hit, view, selection, lens, modes, url, ui, loadData, staticLayers,
  panelEl, panels, shareInfo, parts,
}) {
  const { search, share, help, reports, pedia, minimap } = parts;
  Object.assign(app, {
    // data. Optional files arrive via loadData(name) (and the "data" event); see docs/DATA_CONTRACTS.md.
    data: {
      world: model.world, cities: model.cities, states: model.states, nation: model.nation, lenses: model.lenses,
      resources: model.resources, sources: model.sources, counties: null,
    },
    loadData,
    loadCounties: () => loadData("counties"),
    w, cam, state, cityById: model.cityById, lensById: model.lensById,
    // drawing
    requestDraw: renderer.requestDraw,
    invalidate() { renderer.dropCache(); invalidateHighlight(); renderer.requestDraw(); },
    registerOverlay: layers.registerOverlay,
    unregisterOverlay: layers.unregisterOverlay,
    // static map layers (drawn into the cached map; see render/map.js Z for the slots)
    registerStaticLayer: layers.registerStaticLayer,
    unregisterStaticLayer: layers.unregisterStaticLayer,
    staticLayers: () => [...staticLayers],
    layerZ: LAYER_Z,
    hitLayer: (mx, my) => {
      const h = hit.hitLayer(mx, my);
      return h ? { layer: h.layer.id, item: h.item } : null;
    },
    setHighlight(h) { state.highlight = h || null; renderer.requestDraw(); },
    highlightBounds: (h = state.highlight) => highlightBounds(w, h),
    setResourceFilter(f) { state.resourceFilter = f || null; renderer.requestDraw(); },
    setShowResources(on) {
      if (!!on !== state.showResources && w.resources) parts.resBtn?.click();
    },
    // selection, lenses, camera
    selectCity(city, { fly = true } = {}) {
      if (typeof city === "string") city = model.cityById.get(city) || null;
      return city ? selection.selectCity(city, { fly }) : selection.clearSelection();
    },
    selectState(ref, { fly = true } = {}) {
      const idx = stateIndex(w, ref);
      return idx >= 0 ? selection.selectState(idx, { fly }) : selection.clearSelection();
    },
    clearSelection: selection.clearSelection,
    setLens(ref) {
      const found = ref == null ? null : typeof ref === "string" ? model.lensById.get(ref) || null : ref;
      if (found !== state.lens) lens.setLens(found);
      // A mode's own lens (an advisor colouring the map) shows on the lens button but does not take a quick slot.
      if (found && !modes.mode) lens.dock.remember(found.id);
    },
    registerLens: lens.registerLens,
    setBand: lens.setBand,
    flyTo(x, y, scale = cam.scale, ms = 750) { view.flyToVisible(x, y, scale, ms); },
    fitBounds: view.fitBounds,
    home() { const h = view.homeView(); cam.flyTo(h.x, h.y, h.s, 750); session.userMoved = false; renderer.requestDraw(); },
    visibleArea: () => view.visibleArea(),
    isMobile,
    // hit testing (screen css px)
    cellAt: hit.cellAt,
    hitResource: hit.hitResource,
    hitCity: (mx, my) => hit.hitCity(mx, my) || null,
    // events
    on: events.on, off: events.off, emit: events.emit,
    // modes + URL
    registerMode: modes.registerMode,
    setMode: modes.setMode,
    hasMode: modes.hasMode,
    hash: { register: url.register, update: url.schedule, soon: url.soon, flush: url.flush, value: url.value },
    // DOM hosts; panels can be replaced by an extension (e.g. the City view)
    ui,
    panels: { ...panels, element: panelEl },
    // the built-in modules, for poking at things from the console
    search, share, help, lensDock: lens.dock, reports, pedia, minimap, shareInfo, url, perf: renderer.perf,
    stats() {
      const { perf } = renderer;
      const avg = (a) => (a.length ? a.reduce((p, q) => p + q, 0) / a.length : 0);
      return { staticAvg: avg(perf.static), staticLast: perf.static.at(-1), frameAvg: avg(perf.frame), frameLast: perf.frame.at(-1) };
    },
  });
  Object.defineProperties(app, {
    mode: { get: () => modes.mode, enumerable: true }, // name of the active mode or null
    modeParams: { get: () => modes.modeParams, enumerable: true },
  });
  window.__app = app;
  return app;
}
