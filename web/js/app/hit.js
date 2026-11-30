// What is under a screen point (css px), the hover tooltip, and the "hover" and "camera" events extensions listen to.
import { showCellTooltip, showCityTooltip, showHtmlTooltip, hideTooltip } from "../ui/tooltip.js";
import { layerActive, layerError } from "../render/map.js";

/** The "camera" event: at most every 100 ms while the camera moves, plus once when it settles. deps: {cam, w, events}. Returns emitCamera(). */
export function createCameraEvents({ cam, w, events }) {
  let camEmitAt = 0, camTimer = 0;
  return function emitCamera() {
    const now = performance.now();
    const fire = () => {
      camEmitAt = performance.now();
      camTimer = 0;
      events.emit("camera", { x: cam.x, y: cam.y, scale: cam.scale, Rpx: w.grid.R * cam.scale, moving: cam.moving });
    };
    if (now - camEmitAt >= 100) {
      clearTimeout(camTimer);
      fire();
    } else if (!camTimer) camTimer = setTimeout(fire, 100 - (now - camEmitAt));
    if (!cam.moving) {
      clearTimeout(camTimer);
      camTimer = setTimeout(fire, 120); // trailing event with the settled view
    }
  };
}

/** deps: {cam, w, state, renderer (app/renderCache.js: banner hits, cached resource icons), staticLayers, events, requestDraw}. */
export function createHit({ cam, w, state, renderer, staticLayers, events, requestDraw }) {
  const hitCity = (mx, my) => renderer.hits().find((h) => mx >= h.x && mx <= h.x + h.w && my >= h.y && my <= h.y + h.h)?.city;
  const cellAt = (mx, my) => w.grid.cellAt(...cam.toWorld(mx, my));
  // The resource icon under a screen point (css px), from where the cached static layer placed the icons.
  function hitResource(mx, my) {
    const { cache } = renderer;
    if (!state.showResources || !cache.vp) return null;
    const k = cam.scale / cache.vp.s; // the cache is blitted scaled while a zoom settles
    for (const p of cache.hits.resources) {
      const [sx, sy] = cam.toScreen(p.x, p.y);
      const r = p.r * k + 1;
      if ((mx - sx) ** 2 + (my - sy) ** 2 <= r * r) return p.item;
    }
    return null;
  }
  // The topmost registered static layer item under a screen point (css px): {layer, item} or null. Layers are asked
  // from the highest z down, only when drawn at the current zoom, with the pointer in world km.
  function hitLayer(mx, my) {
    if (!staticLayers.length) return null;
    const Rpx = w.grid.R * cam.scale;
    let xy = null;
    for (let k = staticLayers.length - 1; k >= 0; k--) {
      const l = staticLayers[k];
      if (typeof l.hit !== "function" || !layerActive(l, Rpx)) continue;
      xy ??= cam.toWorld(mx, my);
      let item = null;
      try {
        item = l.hit(xy[0], xy[1], Rpx);
      } catch (err) {
        layerError(l, "hit", err);
      }
      if (item != null) return { layer: l, item };
    }
    return null;
  }

  let lastHover = { cell: -1, city: null, resource: null, layer: null, item: null };
  function emitHover(cell, city, resource, x = null, y = null, lh = null) {
    const layer = lh?.layer.id ?? null, item = lh?.item ?? null;
    if (cell === lastHover.cell && city === lastHover.city && resource === lastHover.resource && layer === lastHover.layer && item === lastHover.item) return;
    // x, y: screen css px of the pointer (null when it left the map); layer / item: a static layer's hit, or null
    lastHover = { cell, city, resource, x, y, layer, item };
    events.emit("hover", lastHover);
  }
  function hover(mx, my) {
    const city = hitCity(mx, my);
    const cell = cellAt(mx, my);
    if (cell !== state.hoverCell) {
      state.hoverCell = cell;
      requestDraw();
    }
    const lh = city ? null : hitLayer(mx, my);
    let tip = null;
    if (lh && typeof lh.layer.tooltip === "function") {
      try {
        tip = lh.layer.tooltip(lh.item);
      } catch (err) {
        layerError(lh.layer, "tooltip", err);
      }
    }
    if (city) showCityTooltip(mx, my, city);
    else if (tip != null && tip !== "") showHtmlTooltip(mx, my, tip);
    else if (cell >= 0) showCellTooltip(mx, my, w, cell, state.lens, state.showResources);
    else hideTooltip();
    if (events.has("hover")) emitHover(cell, city || w.cityByCell.get(cell) || null, hitResource(mx, my), mx, my, lh);
  }

  return { hitCity, cellAt, hitResource, hitLayer, emitHover, hover };
}
