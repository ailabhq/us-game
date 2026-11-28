// The Print pills on the map (#10 point 4). When a Release lands, its Print appears on the Question's tile, a city's hex or
// a state's name, as a pill that stays there: the tile's new real value. For a few seconds a "+N pts" pops above it,
// coloured by the sign of the viewer's Points. The pop is skipped under prefers-reduced-motion.
//
// This is a screen overlay (app.registerOverlay with space "screen"), drawn after the city banners and never into a share
// image. It draws only the Prints the week model says have landed, so a Print never shows before its Release. The map
// is idle between frames, so the pop asks for frames only while it is on screen.
import { pointsSign, pointsText, valueText } from "./results.js";
import { pillsOf } from "./week.js";

export const POP_MS = 4500;
const POP_RISE = 26;
const PILL = { h: 20, padX: 8, below: 17, font: '600 12px system-ui, -apple-system, "Segoe UI", sans-serif', pop: '700 15px system-ui, -apple-system, "Segoe UI", sans-serif' };
const COLORS = { pos: "#6ee08a", neg: "#ff8b73", zero: "#d6d0bd" };
const SIGN = ["neg", "zero", "pos"];

/** Where a Question's tile is in world km: a metro's own hex, or a state's name anchor. null when the map does not draw it. */
export function tileOf(app, q) {
  const { kind, id, state } = q.place;
  if (kind === "state") {
    const idx = app.w.raw.states.findIndex((s) => s.fips === id || s.abbr === state);
    const label = idx < 0 ? null : app.w.stateLabels?.find((l) => l.state === idx);
    return label ? { x: label.x, y: label.y } : null;
  }
  const city = app.cityById.get(id);
  return city?.cell == null ? null : { x: app.w.grid.cx(city.cell), y: app.w.grid.cy(city.cell) };
}

const prefersReducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

function pillPath(ctx, x, y, w, h) {
  const r = h / 2;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** `reducedMotion()` and `clock()` (ms, monotonic) are injected so a test can drive both. */
export function createPills(app, { reducedMotion = prefersReducedMotion, clock = () => performance.now() } = {}) {
  let items = []; // {id, text, x, y, points}
  let pops = []; // {item, text, sign, start}
  const widths = new Map();
  const overlay = {
    id: "predict-pills",
    z: 120,
    space: "screen",
    hidden: false,
    draw(ctx, cam) {
      if (!items.length) return;
      const t = clock();
      pops = pops.filter((p) => t - p.start < POP_MS);
      ctx.save();
      ctx.font = PILL.font;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const it of items) {
        const [sx, sy] = cam.toScreen(it.x, it.y);
        if (sx < -80 || sy < -60 || sx > cam.w + 80 || sy > cam.h + 60) continue;
        if (!widths.has(it.text)) widths.set(it.text, ctx.measureText(it.text).width + PILL.padX * 2);
        const w = widths.get(it.text);
        const y = sy + PILL.below - PILL.h / 2;
        pillPath(ctx, sx - w / 2, y, w, PILL.h);
        ctx.fillStyle = "rgba(18,28,40,.94)";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#e8c66a";
        ctx.stroke();
        ctx.fillStyle = "#fff3cf";
        ctx.fillText(it.text, sx, y + PILL.h / 2 + 0.5);
      }
      ctx.font = PILL.pop;
      for (const p of pops) {
        const [sx, sy] = cam.toScreen(p.item.x, p.item.y);
        const k = (t - p.start) / POP_MS;
        const grow = k < 0.06 ? 0.6 + (k / 0.06) * 0.55 : k < 0.12 ? 1.15 - ((k - 0.06) / 0.06) * 0.15 : 1;
        const alpha = k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4;
        const y = sy + PILL.below - PILL.h / 2 - 10 - POP_RISE * Math.min(1, k * 3);
        ctx.save();
        ctx.globalAlpha = Math.max(0, alpha);
        ctx.translate(sx, y);
        ctx.scale(grow, grow);
        ctx.lineJoin = "round";
        ctx.lineWidth = 4;
        ctx.strokeStyle = "rgba(10,16,24,.9)";
        ctx.strokeText(p.text, 0, 0);
        ctx.fillStyle = COLORS[p.sign];
        ctx.fillText(p.text, 0, 0);
        ctx.restore();
      }
      ctx.restore();
      if (pops.length) app.requestDraw();
    },
  };
  let registered = false; // a map with no week to show has no overlay at all

  return {
    overlay,
    /**
     * A new week model, or null: `fresh` lists the Questions that landed since the last one. A Print that was there when
     * the page opened has a pill and no pop.
     */
    set(week, fresh = []) {
      if (week && !registered) {
        app.registerOverlay(overlay);
        registered = true;
      }
      items = [];
      if (week) {
        for (const p of pillsOf(week)) {
          const tile = tileOf(app, p.q);
          if (tile) items.push({ id: p.q.id, text: valueText(p.q.series, p.print), points: p.points, ...tile });
        }
      }
      pops = reducedMotion() ? [] : pops.filter((p) => items.some((i) => i.id === p.item.id));
      if (!reducedMotion()) {
        const t = clock();
        for (const it of items) {
          if (fresh.includes(it.id) && it.points !== null) pops.push({ item: it, text: pointsText(it.points), sign: SIGN[pointsSign(it.points) + 1], start: t });
        }
      }
      app.requestDraw();
    },
    /** Hide every pill while a Scenario is in the dock: a Scenario's Prints are not this map's. */
    suppress(on) {
      if (overlay.hidden === !!on) return;
      overlay.hidden = !!on;
      app.requestDraw();
    },
    get count() { return items.length; },
  };
}
