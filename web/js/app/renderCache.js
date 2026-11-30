// The map's frame loop and its static layer cache.
//
// Tiles, glyphs, rivers, borders, labels and resources are rendered into an offscreen canvas covering the view plus a
// margin. Panning blits it; zooming blits it scaled and re-renders once the camera settles. A frame draws the cache,
// then the overlays, the highlight and the city banners over it.
import * as mapRender from "../render/map.js";
import { drawBanners } from "../render/banners.js";
import { drawHighlight, drawOverlays } from "../render/overlays.js";
import { isMobile } from "./view.js";

const CACHE_MARGIN = 160; // css px of map rendered beyond each edge of the viewport, so short pans are a blit
const PAN_LEAD = 0.6; // a pan that runs off the cache re-renders it shifted this share of the margin ahead
const SELECT_ANIM_MS = 33; // ~30 fps while a state's border highlight animates
// The first render at a new zoom paints that zoom's terrain and city sprites (150-300 ms when zoomed in). Once the
// view settles, idle time paints them for the next zoom step in and out, a strip at a time, so a wheel notch or a
// +/- key lands on warm caches. Any camera move, lens or toggle change abandons the remaining work.
const WARM_STEPS = [1.25, 0.8]; // ~one wheel notch (e^±0.22) and one sprite bucket (2^±0.25) in, then out
const WARM_STRIPS = 6;

/** What the renderer paints with. A test hands in recorders; the page uses these. */
export const PAINT = {
  drawStatic: mapRender.drawStatic,
  drawOverlay: mapRender.drawOverlay,
  warmSprites: mapRender.warmSprites,
  isAnimating: mapRender.isAnimating,
  OCEAN_BG: mapRender.OCEAN_BG,
  drawBanners,
  drawHighlight,
  drawOverlays,
};

const record = (list, ms) => {
  list.push(ms);
  if (list.length > 60) list.shift();
};

/**
 * deps: {canvas, cam, w, nation, model (reads `resources`, `cityById`), state, session (app/view.js), staticLayers,
 * overlays (the registries app.registerStaticLayer / registerOverlay fill), app,
 * dockState(), emitCamera(), parts (`parts.url` the hash state, `parts.minimap`: built after this module), paint}.
 * Returns {requestDraw, draw(moving), dropCache(), scheduleWarm(), hits() → the banner hit boxes of the last frame,
 * cache, perf}.
 */
export function createRenderer({ canvas, cam, w, nation, model, state, session, staticLayers, overlays, app, dockState, emitCamera, parts, paint = PAINT }) {
  const ctx = canvas.getContext("2d");
  const perf = { static: [], frame: [], warm: [] }; // ms per static render / frame / idle warm-up strip
  let hits = [];
  let queued = false;
  let lastFrame = 0;
  let animTimer = 0;
  let lastCamSig = "";
  let lastUrlCamSig = "";

  // --- static layer cache ----------------------------------------------------------------------------------------
  const cache = { cv: document.createElement("canvas"), key: null, vp: null, hits: { resources: [] } };
  const cctx = cache.cv.getContext("2d");
  // Each registered layer's id, visibility and own sig() are part of the key, so toggling or restyling a layer
  // re-renders the cache (and nothing else does).
  const layersSig = () => staticLayers.map((l) => {
    let vis = 1, sig = "";
    try {
      vis = typeof l.visible !== "function" || l.visible() !== false ? 1 : 0;
      sig = vis && typeof l.sig === "function" ? String(l.sig() ?? "") : "";
    } catch (err) {
      mapRender.layerError(l, "sig", err);
    }
    return `${l.id}:${vis}:${sig}`;
  }).join(";");
  const cacheKey = () =>
    `${state.lens?.id ?? "terrain"}|${state.band ? state.band.join(",") : ""}|${state.showResources ? 1 : 0}|${session.dpr}|${cam.w}x${cam.h}` +
    `|${state.selectedCity?.id ?? ""}|${mapRender.resourceFilterSig(state.resourceFilter)}|${layersSig()}`;

  // lead: [-1|0|1, -1|0|1], the direction a pan ran off the cache; the new cache reaches further that way (and less
  // the other way, same size), so a steady pan re-renders less often.
  function renderStatic(lead = null) {
    const t0 = performance.now();
    const dpr = session.dpr;
    const s = cam.scale;
    const v = cam.view();
    const m = CACHE_MARGIN / s;
    const ox = lead ? lead[0] * PAN_LEAD * m : 0, oy = lead ? lead[1] * PAN_LEAD * m : 0;
    const vp = {
      x0: v.x0 - m + ox, y0: v.y0 - m + oy, x1: v.x1 + m + ox, y1: v.y1 + m + oy, s, dpr,
      cssW: cam.w + 2 * CACHE_MARGIN, cssH: cam.h + 2 * CACHE_MARGIN,
    };
    const W = Math.ceil(vp.cssW * dpr), H = Math.ceil(vp.cssH * dpr);
    if (cache.cv.width !== W || cache.cv.height !== H) {
      cache.cv.width = W;
      cache.cv.height = H;
    }
    const hitsOut = {};
    paint.drawStatic(cctx, vp, w, {
      lens: state.lens, showResources: state.showResources, resourceFilter: state.resourceFilter, selectedCity: state.selectedCity, hits: hitsOut,
      layers: staticLayers, app,
    });
    cache.hits = { resources: hitsOut.resources || [] };
    cache.vp = vp;
    cache.key = cacheKey();
    record(perf.static, performance.now() - t0);
  }

  // --- sprite warm-up ----------------------------------------------------------------------------------------
  const warm = { cv: null, ctx: null, handle: 0, jobs: [], sig: "" };
  const idle = typeof requestIdleCallback === "function"
    ? (fn) => requestIdleCallback(fn, { timeout: 2000 })
    : (fn) => setTimeout(() => fn({ timeRemaining: () => 12, didTimeout: false }), 250);
  const cancelIdle = typeof cancelIdleCallback === "function" ? cancelIdleCallback : clearTimeout;
  const warmSig = () => `${cam.x},${cam.y},${cam.scale}|${cacheKey()}`;
  function scheduleWarm() {
    if (typeof paint.warmSprites !== "function") return;
    if (warm.handle) cancelIdle(warm.handle);
    warm.handle = 0;
    warm.jobs = [];
    warm.sig = warmSig();
    const v = cam.view();
    const cx = (v.x0 + v.x1) / 2, cy = (v.y0 + v.y1) / 2;
    for (const f of WARM_STEPS) {
      const s = cam.clampScale(cam.scale * f);
      if (Math.abs(s / cam.scale - 1) < 0.05) continue; // at a zoom limit
      const hw = (cam.w / 2 + CACHE_MARGIN) / s, hh = (cam.h / 2 + CACHE_MARGIN) / s;
      const y0 = cy - hh, sh = (2 * hh) / WARM_STRIPS;
      for (let k = 0; k < WARM_STRIPS; k++) {
        warm.jobs.push({ x0: cx - hw, x1: cx + hw, y0: y0 + k * sh, y1: y0 + (k + 1) * sh, s, dpr: session.dpr });
      }
    }
    if (warm.jobs.length) warm.handle = idle(runWarm);
  }
  function runWarm(deadline) {
    warm.handle = 0;
    if (document.hidden || cam.moving || session.gestureZoom || warm.sig !== warmSig()) { warm.jobs = []; return; }
    if (!warm.cv) {
      warm.cv = document.createElement("canvas");
      warm.cv.width = warm.cv.height = 8; // stamps land off-canvas; only the sprite caches get painted
      warm.ctx = warm.cv.getContext("2d");
    }
    do {
      const vp = warm.jobs.shift();
      try {
        const t0 = performance.now();
        paint.warmSprites(warm.ctx, vp, w, { lens: state.lens, selectedCity: state.selectedCity, layers: staticLayers, app });
        record(perf.warm, performance.now() - t0);
      } catch (err) {
        console.warn("sprite warm-up failed", err);
        warm.jobs = [];
      }
    } while (warm.jobs.length && deadline.timeRemaining() > 6);
    if (warm.jobs.length) warm.handle = idle(runWarm);
  }

  function draw(moving) {
    const t0 = performance.now();
    const dpr = session.dpr;
    const v = cam.view();
    const c = cache.vp;
    const sameKey = c && cache.key === cacheKey();
    const covers = sameKey && v.x0 >= c.x0 && v.y0 >= c.y0 && v.x1 <= c.x1 && v.y1 <= c.y1;
    const ratio = c ? cam.scale / c.s : 1;
    // Re-render when the cache misses the view, when the zoom has settled, or when a zoom-in gets too blurry.
    // A pinch counts as moving: the scale changes every pointer event, and re-rendering each one would stall.
    const settling = moving || session.gestureZoom;
    if (!covers || (!settling && Math.abs(ratio - 1) > 1e-3) || ratio > 2) {
      // A pure pan (same layer, same zoom) that ran off an edge: lead the new cache in that direction.
      const pan = sameKey && cam.scale === c.s && !session.gestureZoom
        ? [v.x0 < c.x0 ? -1 : v.x1 > c.x1 ? 1 : 0, v.y0 < c.y0 ? -1 : v.y1 > c.y1 ? 1 : 0] : null;
      renderStatic(pan);
      if (!settling) scheduleWarm();
    }

    const vp = cache.vp;
    const k = cam.scale / vp.s;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = paint.OCEAN_BG;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    const [dx, dy] = cam.toScreen(vp.x0, vp.y0);
    ctx.drawImage(cache.cv, dx, dy, vp.cssW * k, vp.cssH * k);

    const s = cam.scale;
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (cam.w / 2 - cam.x * s), dpr * (cam.h / 2 - cam.y * s));
    paint.drawOverlay(ctx, cam, w, state);
    if (state.highlight) paint.drawHighlight(ctx, cam, w, state, { resourceHits: cache.hits.resources, items: model.resources?.items, cityById: model.cityById });
    if (overlays.length) paint.drawOverlays(ctx, cam, overlays, app, { dpr, zMax: 100 });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Plates of cities beside an open dock stay clear of it (desktop docks only; phones use a bottom sheet).
    const d = isMobile() ? null : dockState();
    state.bannerBounds = d && d.open ? { x0: d.l, x1: cam.w - d.r } : null;
    hits = paint.drawBanners(ctx, cam, w, state, nation.yields, nation);
    if (overlays.length) paint.drawOverlays(ctx, cam, overlays, app, { dpr, zMin: 100 });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    parts.minimap.draw();
    record(perf.frame, performance.now() - t0);
  }

  function frame(now) {
    queued = false;
    const dt = lastFrame ? (now - lastFrame) / 1000 : 1 / 60;
    const moving = cam.step(dt);
    draw(moving);
    lastFrame = moving ? now : 0;
    const camSig = `${cam.x},${cam.y},${cam.scale}`;
    if (camSig !== lastCamSig) {
      lastCamSig = camSig;
      emitCamera();
    }
    // The link follows a flight's destination (written right away), and otherwise the camera itself, debounced so
    // it catches up once a pan or zoom settles. Re-scheduling on every flight frame would hold it back until landing.
    const f = cam.flight;
    const urlCamSig = f ? `f${f.x1},${f.y1},${f.s1}` : camSig;
    if (urlCamSig !== lastUrlCamSig) {
      lastUrlCamSig = urlCamSig;
      parts.url.schedule();
    }
    if (moving) requestDraw();
    else if (selectionAnimates() && !document.hidden && !animTimer) {
      // Keep the selected state's border highlight animating, at a gentle frame rate.
      animTimer = setTimeout(() => { animTimer = 0; requestDraw(); }, SELECT_ANIM_MS);
    }
  }
  // render/map.js says whether the selected state's border pulses (off with prefers-reduced-motion).
  function selectionAnimates() {
    if (typeof paint.isAnimating === "function") return !!paint.isAnimating(state);
    return state.selectedState != null && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  function requestDraw() {
    if (!queued) {
      queued = true;
      requestAnimationFrame(frame);
    }
  }

  return { requestDraw, draw, dropCache: () => { cache.key = null; }, scheduleWarm, hits: () => hits, cache, perf };
}
