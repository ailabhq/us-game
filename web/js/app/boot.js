// Boot: loads the core data, builds the map from the modules in app/, hands extensions their API and lifts the splash.
// This file only wires; the logic lives in the module each step names. main.js calls boot() in the browser.
//
// Every module takes the parts it needs. A part another module builds later (the URL state, the minimap, the widgets)
// is read from `parts` at call time, so the order below is the order the page builds in:
//   data, state, renderer (frame loop + static cache), view (camera framing), selection, lens, widgets, URL state,
//   input, extension API, first frame, extensions.
import { Camera } from "../camera.js";
import { renderTopbar } from "../ui/topbar.js";
import { hideTooltip } from "../ui/tooltip.js";
import { initLensDock } from "../ui/lenses.js";
import { initPedia } from "../ui/pedia.js";
import { installSheetSwipe } from "../ui/infoPanel.js";
import { openCityPanel, closeCityPanel } from "../ui/cityPanel.js";
import { openStatePanel } from "../ui/statePanel.js";
import { initYieldReports } from "../ui/yieldReport.js";
import { Minimap } from "../ui/minimap.js";
import { installExtensions } from "../ext/index.js";
import { initSearch } from "./search.js";
import { createEmitter, createModes, createUi, createMapToggles } from "./api.js";
import { initShare } from "./share.js";
import { initHelp } from "./help.js";
import { createLoader } from "./loader.js";
import { createLateFiles, createDataLoader, createModel, failedAtBootText, loadCore, loadEagerFiles } from "./data.js";
import { createDockState, createView, newSession } from "./view.js";
import { createRenderer } from "./renderCache.js";
import { createCameraEvents, createHit } from "./hit.js";
import { createSelection } from "./selection.js";
import { createLens } from "./lens.js";
import { createMapUrl } from "./mapUrl.js";
import { createShareMap } from "./shareMap.js";
import { installKeyboard, installPointer } from "./input.js";
import { assembleApp, createLayerRegistry } from "./extensionApi.js";
import { createResourcesToggle, createToast, focusPanel, installMinimapToggle, paintTopbarIcons } from "./chrome.js";
import { holdSplash } from "./splash.js";

/** The DOM-building parts of the page. A test hands in fakes for the ones it does not exercise. */
export const WIDGETS = {
  initLensDock, initPedia, initHelp, initSearch, initShare, initYieldReports, Minimap, createUi, createMapToggles, renderTopbar, installSheetSwipe,
  panels: { city: openCityPanel, state: openStatePanel, close: closeCityPanel }, // app.panels; an extension may replace them
};

// render/snapshot.js draws a whole view into any canvas; optional, with a local fallback.
const importSnapshot = () => import("../render/snapshot.js").catch((err) => {
  console.warn("render/snapshot.js did not load; using the local fallback", err);
  return null;
});

/**
 * env: {loader (app/loader.js), loadSnapshot() → Promise of render/snapshot.js or null, install(app) (ext/index.js),
 * widgets (WIDGETS), paint (app/renderCache.js PAINT)}. Each defaults to what the page uses.
 * Resolves {app, installing} once the first frame is asked for; `installing` is the extensions' install, still running.
 * Rejects when the page cannot start: a required file is missing, or the build is broken.
 */
export async function boot({ loader = createLoader(), loadSnapshot = importSnapshot, install = installExtensions, widgets = WIDGETS, paint } = {}) {
  const snapshotLoad = loadSnapshot();
  const parts = {}; // built after the modules that call them; see the header
  const core = await loadCore({ loader, onLate: (name, value) => parts.late.adopt(name, value) });
  parts.optional = core.optional;
  const model = createModel(core);
  const { world, cities, nation, w } = model;
  const state = {
    cities, lens: null, band: null, hoverCell: -1, selectedCity: null, selectedState: null, showResources: !!w.resources,
    highlight: null, // {cells?, cities?, states?, resources?, dimOthers?, color?} (render/overlays.js)
    resourceFilter: null, // {types?: Set<typeId>, minValue?: number}
  };
  const overlays = []; // app.registerOverlay(), sorted by z
  const staticLayers = []; // app.registerStaticLayer(), sorted by z (stable): drawn inside the cached static map
  const events = createEmitter();
  const panelEl = document.getElementById("city-panel");
  // The extension API object; filled in by assembleApp below, before anything can run against it.
  const app = {};
  const modes = createModes(app);
  events.on("mode", () => hideTooltip()); // a stale tooltip must not float over a mode's panels
  const snapshot = await snapshotLoad;

  const canvas = document.getElementById("map");
  const cam = new Camera(world.width, world.height);
  const session = newSession();
  const emitCamera = createCameraEvents({ cam, w, events });
  const dockState = createDockState(parts);
  const renderer = createRenderer({ canvas, cam, w, nation, model, state, session, staticLayers, overlays, app, dockState, emitCamera, parts, paint });
  const { requestDraw } = renderer;

  parts.minimap = new widgets.Minimap(document.getElementById("minimap"), w, cam, (x, y) => {
    session.userMoved = true;
    cam.centerOn(x, y);
    requestDraw();
    parts.url.schedule();
  });
  parts.pedia = widgets.initPedia(model);
  parts.help = widgets.initHelp();

  const view = createView({ cam, w, world, canvas, session, panelEl, dockState, requestDraw, events, parts });
  const selection = createSelection({ w, state, canvas, model, events, app, view, requestDraw, parts });
  const lens = createLens({ w, state, model, events, renderer, requestDraw, selection, parts, initDock: widgets.initLensDock });
  const late = createLateFiles({ model, app, state, optional: core.optional, lens, renderer, requestDraw, selection, parts });
  parts.late = late;
  parts.needs = late.needs;
  widgets.installSheetSwipe(() => selection.clearSelection());

  const url = createMapUrl({ w, state, cam, session, model, view, lens, selection, requestDraw, parts });
  parts.url = url;

  // --- top bar, search, share, help ------------------------------------------------------------------------------
  paintTopbarIcons();
  parts.search = widgets.initSearch({
    cities,
    states: w.raw.states.map((s, i) => ({ name: model.states?.[i]?.name || s.name, abbr: s.abbr, population: model.states?.[i]?.population })),
    onPick(r) {
      if (r.kind === "city") selection.selectCity(r.city, { fly: true });
      else selection.selectState(r.index, { fly: true });
    },
  });
  const toast = createToast();
  parts.toast = toast;
  const ui = widgets.createUi(app, {
    toast,
    // A dock opened, closed or changed width: the usable map area changed.
    onLayout: () => { view.onDocksChanged(); requestDraw(); events.emit("resize", { w: cam.w, h: cam.h, dpr: session.dpr, docks: true }); },
  });
  parts.ui = ui;

  const shareMap = createShareMap({ world, w, nation, state, cam, view, staticLayers, overlays, app, snapshot, selection });
  parts.share = widgets.initShare({
    button: document.getElementById("btn-share"),
    getInfo: shareMap.shareInfo,
    beforeCopy: () => url.flush(),
    fileName: shareMap.fileName,
    onToast: toast,
  });
  // National reports under the top-bar stats.
  parts.reports = widgets.initYieldReports({
    nation, states: model.states, cities, lenses: model.lenses.lenses, lensVintage: model.lenses.vintage,
    // A row picked from a report opens the place's panel; keyboard focus follows it there.
    onState: (idx) => { selection.selectState(idx, { fly: true }); focusPanel(); },
    onCity: (city) => { selection.selectCity(city, { fly: true }); focusPanel(); },
    onLens: (id) => {
      const picked = model.lensById.get(id);
      if (!picked) return;
      if (picked !== state.lens) lens.setLens(picked);
      lens.dock.remember(picked.id);
    },
  });
  document.getElementById("btn-help").onclick = () => parts.help.toggle();
  document.getElementById("btn-pedia").onclick = () => parts.pedia.open();

  // --- resources toggle + minimap toggle + layer switches --------------------------------------------------------
  const { resBtn, syncResBtn } = createResourcesToggle({ w, state, requestDraw });
  parts.resBtn = resBtn;
  parts.syncResBtn = syncResBtn;
  installMinimapToggle(parts.minimap);
  // Map layer switches (app.ui.addMapToggle), in a menu next to the Resources toggle; kept in the hash (layers=).
  const mapToggles = widgets.createMapToggles({
    dock: document.getElementById("lens-dock"), after: resBtn, area: document.getElementById("lens-area"),
    hash: { register: url.register, update: url.schedule, value: url.value },
    onChange: () => requestDraw(),
  });
  parts.mapToggles = mapToggles;
  ui.addMapToggle = mapToggles.add;
  ui.mapToggles = mapToggles.list;
  ui.setMapToggle = mapToggles.set;

  // --- input -----------------------------------------------------------------------------------------------------
  const hit = createHit({ cam, w, state, renderer, staticLayers, events, requestDraw });
  installPointer({ canvas, cam, w, state, session, hit, view, requestDraw, events, modes, selection });
  parts.input = installKeyboard({ cam, w, state, model, view, requestDraw, events, modes, selection, lens, parts });
  window.addEventListener("resize", view.resize);
  document.addEventListener("visibilitychange", () => !document.hidden && view.resize());

  // --- extension API ---------------------------------------------------------------------------------------------
  const loadData = createDataLoader({ loader, app, events });
  const layers = createLayerRegistry({ staticLayers, overlays, renderer, requestDraw, app });
  assembleApp(app, {
    model, w, cam, state, session, events, renderer, layers, hit, view, selection, lens, modes, url, ui, loadData, staticLayers,
    panelEl, panels: widgets.panels, shareInfo: shareMap.shareInfo, parts,
  });

  // --- go --------------------------------------------------------------------------------------------------------
  widgets.renderTopbar(nation);
  view.resize();
  lens.setLens(null);
  lens.dock.render(null, null);
  url.applyCurrent(true); // after the home fit, so "at" zoom is relative to it
  const failedAtBoot = failedAtBootText(core.optional);
  if (failedAtBoot) toast(failedAtBoot);
  core.markReady();
  holdSplash(app);
  loadEagerFiles(loadData); // after the first frame is on its way
  // Extensions load after the first frame is on its way; a missing extension folder is fine.
  app.on("extensions", (installed) => {
    lens.dock.settle();
    if (!installed.includes("./predict/index.js")) app.endSplash();
  });
  return { app, installing: install(app) };
}
