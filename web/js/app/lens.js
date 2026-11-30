// The active lens and band: setting one recolours the map, rebuilds the minimap and tells the URL and the "lens" event.
// Also the registry extensions add lenses to (app.registerLens), and the lens dock (the picker and the legend).
//
// deps: {w, state, model (app/data.js: lenses, sources, lensById), events, renderer (app/renderCache.js), requestDraw,
// selection (app/selection.js: describeCanvas), parts, initDock}. `parts` holds what boot builds after this module: minimap, url.
import { applyLens } from "../world.js";
import { initLensDock } from "../ui/lenses.js";

export function createLens({ w, state, model, events, renderer, requestDraw, selection, parts, initDock = initLensDock }) {
  const lensFile = model.lenses;
  const dock = initDock({
    lenses: lensFile, sources: model.sources, w,
    onPick: (lens) => setLens(lens),
    onBand: (band) => setBand(band),
  });

  let minimapQueued = false;
  const rebuildMinimap = () => {
    if (minimapQueued) return;
    minimapQueued = true;
    requestAnimationFrame(() => { minimapQueued = false; parts.minimap.rebuild(); });
  };
  let pendingLens = null; // a lens id the link named that no lens has yet: an extension may still register it

  function setLens(lens) {
    const changed = lens !== state.lens;
    state.lens = lens;
    state.band = null;
    pendingLens = null;
    applyLens(w, lens, null);
    dock.render(lens, null);
    rebuildMinimap();
    selection.describeCanvas();
    requestDraw();
    parts.url.schedule();
    if (changed) events.emit("lens", lens);
  }

  function setBand(band) {
    if (!state.lens) return;
    state.band = band;
    applyLens(w, state.lens, band);
    rebuildMinimap();
    requestDraw(); // the cache key includes the band, so the static layer re-renders
  }

  function registerLens(lens, { group } = {}) {
    if (!lens?.id || !Array.isArray(lens.ramp) || !Array.isArray(lens.domain) || lens.values?.length !== w.grid.size) {
      throw new Error("registerLens({id, name, values, ramp, domain, ...}, {group: {id, name}})");
    }
    if (group) lens.group = group.id;
    if (lens.group != null && !lensFile.groups.some((g) => g.id === lens.group)) {
      lensFile.groups.push(group ?? { id: lens.group, name: lens.group });
    }
    const k = lensFile.lenses.findIndex((l) => l.id === lens.id);
    if (k >= 0) lensFile.lenses[k] = lens;
    else lensFile.lenses.push(lens);
    model.lensById.set(lens.id, lens);
    dock.addLens(lens);
    if (pendingLens === lens.id) {
      setLens(lens);
      dock.remember(lens.id);
    } else if (state.lens?.id === lens.id) {
      state.lens = lens;
      applyLens(w, lens, state.band);
      dock.render(lens, state.band);
      renderer.dropCache();
      rebuildMinimap();
      selection.describeCanvas();
      requestDraw();
      events.emit("lens", lens);
    }
  }

  return {
    dock, setLens, setBand, registerLens,
    get pending() { return pendingLens; },
    set pending(id) { pendingLens = id; },
  };
}
