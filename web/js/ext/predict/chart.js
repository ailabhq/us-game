// The Question's chart: up to 36 periods of history drawn as SVG by time, with a slot to the right for the next period.
// A click in the slot sets the median. A drag opens a symmetric range. The low and high handles sit at the median from
// the moment it exists, so the range can be opened from them or from the Low and High fields, and once the range is
// open its ends move on their own. Naive is a dot and Spread a band in the slot, always.
//
// The y-range comes from the history and the Baselines only (#10 points 2 and 3). The chart reads a Question's
// history, naive and spread and no other field, so the Print can neither shape the axis nor appear on it.
import { WINDOW, axisLabel, formatValue, periodIndex } from "./data.js";
import { openRange, roundTo, withHigh, withLow, withMedian } from "./drafts.js";

const SVG = "http://www.w3.org/2000/svg";
const GEO = { w: 480, h: 250, left: 56, right: 8, top: 12, bottom: 26, slotSteps: 6 };
const DRAG_PX = 4;
const PAD = 0.08;

/** The history the chart draws: the last WINDOW periods. */
export const chartHistory = (q) => q.history.slice(-WINDOW);

/** Round a tick step to 1, 2 or 5 times a power of ten. */
function niceStep(raw) {
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag;
}

/**
 * The y-domain {lo, hi, ticks}: the history's valued points and the Baselines' dot and band, padded. Nothing else
 * goes in, which is what keeps the Print out of the scale.
 */
export function yDomain(q) {
  const values = [
    ...chartHistory(q).filter((h) => h.value !== null).map((h) => h.value),
    q.naive.value,
    q.spread.low,
    q.spread.median,
    q.spread.high,
  ];
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const span = hi - lo || q.scale * 4 || 1;
  lo -= span * PAD;
  hi += span * PAD;
  const lowestBaseline = Math.min(q.naive.value, q.spread.low, q.spread.median, q.spread.high);
  if (q.series.nonNegative && lowestBaseline >= 0) lo = Math.max(0, lo); // history stops at 0; a Baseline below 0 keeps its place
  const step = niceStep((hi - lo) / 5);
  const ticks = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + step * 1e-9; t += step) ticks.push(roundTo(t, 10));
  const tickDecimals = Math.min(q.series.decimals, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
  return { lo, hi, ticks, tickDecimals };
}

/** The range a slider handle reports: the axis, widened to hold a Draft that lies off it. */
export function sliderBounds(dom, draft) {
  if (!draft) return { min: dom.lo, max: dom.hi };
  const { low, high } = { low: draft.low ?? draft.median, high: draft.high ?? draft.median };
  return { min: Math.min(dom.lo, low), max: Math.max(dom.hi, high) };
}

/**
 * Where things sit in the SVG's own units. A point sits where its period falls in time, so a stretch the history never
 * printed shows as empty space. The axis is WINDOW periods wide, and widens when the points and the asked period span
 * more than that. The slot starts where the asked period begins.
 */
export function layout(q, dom = yDomain(q)) {
  const { w, h, left, right, top, bottom, slotSteps } = GEO;
  const plot = { x0: left, x1: w - right, y0: top, y1: h - bottom };
  const hist = chartHistory(q);
  const asked = periodIndex(q.period);
  const times = hist.map((p) => periodIndex(p.period));
  const steps = Math.max(WINDOW, hist.length ? asked - times[0] : 0);
  const stepX = (plot.x1 - plot.x0) / (steps + slotSteps);
  const slot = { x0: plot.x0 + steps * stepX, x1: plot.x1 };
  slot.cx = (slot.x0 + slot.x1) / 2;
  const yAt = (v) => plot.y0 + ((dom.hi - Math.min(dom.hi, Math.max(dom.lo, v))) / (dom.hi - dom.lo)) * (plot.y1 - plot.y0);
  const valueAt = (y) => dom.hi - ((Math.min(plot.y1, Math.max(plot.y0, y)) - plot.y0) / (plot.y1 - plot.y0)) * (dom.hi - dom.lo);
  const xAt = (i) => plot.x0 + (steps + 0.5 - (asked - times[i])) * stepX;
  return { plot, slot, stepX, yAt, valueAt, xAt, gapAfter: (i) => times[i + 1] - times[i] > 1.01 };
}

/**
 * A press in the slot or on a handle. With a range already open, a press in the slot adjusts the end on its side of
 * the median, and the median handle moves the median alone. Without a range, a press opens one around itself, and
 * pulling the median dot away does the same around the median.
 * `handle` is "low", "median", "high" or null; `value` is the value under the pointer.
 */
export function gestureStart(draft, { handle, value }) {
  const hasRange = !!draft && (draft.low !== null || draft.high !== null);
  if (handle === "median" && !hasRange) return { mode: "open", startValue: draft.median };
  return { mode: handle ?? (hasRange ? "side" : "open"), startValue: value };
}

/** The Draft after the pointer has moved to `value` (already snapped). */
export function gestureMove(g, draft, value, decimals) {
  switch (g.mode) {
    case "open":
      return openRange(g.startValue, value, decimals);
    case "low":
      return withLow(draft, value);
    case "high":
      return withHigh(draft, value);
    case "median":
      return draft ? withMedian(draft, value) : draft;
    default: // "side": below the median moves only low, above it only high
      if (!draft) return draft;
      if (value < draft.median) return withLow(draft, value);
      if (value > draft.median) return withHigh(draft, value);
      return draft;
  }
}

/** The pointer came up. A press that never moved is a click, which sets the median wherever it fell. */
export function gestureEnd(g, draft, moved) {
  if (moved || g.mode === "low" || g.mode === "high" || g.mode === "median") return draft;
  return withMedian(draft, g.startValue);
}

/** A Draft a gesture put below 0 on a Series that can't be negative: each end that is below it is held at 0. */
export function atFloor(draft, nonNegative) {
  if (!draft || !nonNegative) return draft;
  const held = (v) => (v === null ? null : Math.max(0, v));
  return { median: held(draft.median), low: held(draft.low), high: held(draft.high) };
}

// --- SVG -----------------------------------------------------------------------------------------------------------

function el(tag, attrs = {}, parent) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent?.appendChild(node);
  return node;
}

const text = (parent, x, y, str, attrs = {}) => {
  const t = el("text", { x, y, ...attrs }, parent);
  t.textContent = str;
  return t;
};

/**
 * Draw the chart into `host`. `onDraft(draft)` gets the new Draft after each change from a gesture or a key.
 * Returns {svg, update(draft), destroy()}.
 */
export function createChart({ host, q, draft, onDraft }) {
  const dom = yDomain(q);
  const L = layout(q, dom);
  const { decimals } = q.series;
  const snap = (v) => roundTo(Math.round(v / q.step) * q.step, decimals);
  let current = draft;

  const svg = el("svg", {
    viewBox: `0 0 ${GEO.w} ${GEO.h}`, class: "pr-chart", role: "group", "data-pr": "chart",
    "data-lo": dom.lo, "data-hi": dom.hi, "aria-label": `${q.title}: history and next period`,
  });

  // Axes and history.
  const axes = el("g", { class: "pr-axes" }, svg);
  for (const t of dom.ticks) {
    const y = L.yAt(t);
    el("line", { x1: L.plot.x0, x2: L.plot.x1, y1: y, y2: y, class: "pr-grid" }, axes);
    text(axes, L.plot.x0 - 6, y + 3.5, formatValue(t, dom.tickDecimals), { class: "pr-ytick", "text-anchor": "end", "data-pr": "ytick", "data-value": t });
  }
  const hist = chartHistory(q);
  const xLabels = [0, Math.floor((hist.length - 1) / 2), hist.length - 1];
  for (const i of new Set(xLabels)) {
    text(axes, L.xAt(i), GEO.h - 8, axisLabel(hist[i].period), { class: "pr-xtick", "text-anchor": i === 0 ? "start" : i === hist.length - 1 ? "end" : "middle" });
  }
  text(axes, L.slot.cx, GEO.h - 8, "next", { class: "pr-xtick pr-next", "text-anchor": "middle" });

  // A period the history never printed leaves empty space, bridged by a dashed segment that is not a measurement.
  let d = "";
  let bridges = "";
  let pen = false;
  hist.forEach((h, i) => {
    if (h.value === null) { pen = false; return; }
    const at = `${L.xAt(i).toFixed(1)} ${L.yAt(h.value).toFixed(1)}`;
    if (pen && L.gapAfter(i - 1)) {
      bridges += `M${L.xAt(i - 1).toFixed(1)} ${L.yAt(hist[i - 1].value).toFixed(1)}L${at}`;
      d += `M${at}`;
    } else d += `${pen ? "L" : "M"}${at}`;
    pen = true;
  });
  if (bridges) el("path", { d: bridges, class: "pr-line pr-line-gap", "data-pr": "history-gap" }, svg);
  el("path", { d, class: "pr-line", "data-pr": "history" }, svg);
  const last = [...hist].reverse().find((h) => h.value !== null);
  if (last) el("circle", { cx: L.xAt(hist.lastIndexOf(last)), cy: L.yAt(last.value), r: 2.6, class: "pr-last" }, svg);

  // The next period's slot, with Spread as the band and Naive as the dot.
  el("rect", { x: L.slot.x0, y: L.plot.y0, width: L.slot.x1 - L.slot.x0, height: L.plot.y1 - L.plot.y0, class: "pr-slot", "data-pr": "slot" }, svg);
  const yHi = L.yAt(q.spread.high);
  const yLo = L.yAt(q.spread.low);
  el("rect", {
    x: L.slot.x0 + 2, y: yHi, width: L.slot.x1 - L.slot.x0 - 4, height: Math.max(1.5, yLo - yHi), class: "pr-spread", "data-pr": "spread",
    "data-low": q.spread.low, "data-high": q.spread.high,
  }, svg);
  el("circle", { cx: L.slot.cx, cy: L.yAt(q.naive.value), r: 4.2, class: "pr-naive", "data-pr": "naive", "data-value": q.naive.value }, svg);

  // The Draft: a range box, a median line and three handles. They exist once and move, so a drag keeps its pointer.
  const boxW = Math.min(L.slot.x1 - L.slot.x0 - 10, L.stepX * 2.4);
  const range = el("rect", { x: L.slot.cx - boxW / 2, width: boxW, class: "pr-range", "data-pr": "range" }, svg);
  const medianLine = el("line", { x1: L.slot.x0 + 3, x2: L.slot.x1 - 3, class: "pr-median", "data-pr": "median-line" }, svg);
  const hover = el("line", { x1: L.slot.x0, x2: L.slot.x1, class: "pr-hover" }, svg);
  const hoverText = text(svg, L.slot.x0 - 6, 0, "", { class: "pr-hovertext", "text-anchor": "end" });
  const handles = {};
  for (const name of ["low", "high"]) {
    handles[name] = el("rect", {
      x: L.slot.cx - 9, width: 18, height: 7, rx: 2, class: `pr-handle pr-handle-${name}`, "data-pr": `${name}-handle`, "data-handle": name,
      role: "slider", tabindex: 0, "aria-orientation": "vertical", "aria-label": `${name === "low" ? "Low" : "High"} of the range`,
    }, svg);
  }
  handles.median = el("circle", {
    cx: L.slot.cx, r: 6, class: "pr-handle pr-handle-median", "data-pr": "median-handle", "data-handle": "median",
    role: "slider", tabindex: 0, "aria-orientation": "vertical", "aria-label": "Median",
  }, svg);
  const labels = {};
  for (const name of ["low", "median", "high"]) {
    labels[name] = text(svg, L.slot.x1 - 3, 0, "", { class: `pr-vlabel pr-vlabel-${name}`, "text-anchor": "end", "data-pr": `${name}-label` });
  }

  function paintDraft() {
    const set = !!current;
    for (const node of [range, medianLine, handles.median, labels.median]) node.style.display = set ? "" : "none";
    const hasLow = set && current.low !== null;
    const hasHigh = set && current.high !== null;
    for (const [name, on] of [["low", hasLow], ["high", hasHigh]]) {
      handles[name].style.display = set ? "" : "none";
      handles[name].classList.toggle("pr-handle-idle", !on);
      labels[name].style.display = on ? "" : "none";
    }
    range.style.display = hasLow || hasHigh ? "" : "none";
    if (!set) return;
    const eff = { low: current.low ?? current.median, high: current.high ?? current.median };
    const { min, max } = sliderBounds(dom, current);
    for (const h of Object.values(handles)) {
      h.setAttribute("aria-valuemin", min);
      h.setAttribute("aria-valuemax", max);
    }
    const yM = L.yAt(current.median);
    medianLine.setAttribute("y1", yM);
    medianLine.setAttribute("y2", yM);
    handles.median.setAttribute("cy", yM);
    handles.median.setAttribute("aria-valuenow", current.median);
    handles.median.dataset.value = current.median;
    range.setAttribute("y", L.yAt(eff.high));
    range.setAttribute("height", Math.max(1, L.yAt(eff.low) - L.yAt(eff.high)));
    range.dataset.low = eff.low;
    range.dataset.high = eff.high;
    for (const [name, v] of [["low", eff.low], ["high", eff.high]]) {
      const y = L.yAt(v);
      handles[name].setAttribute("y", name === "low" ? y - 1 : y - 6);
      handles[name].setAttribute("aria-valuenow", v);
      handles[name].dataset.value = v;
      labels[name].setAttribute("y", name === "low" ? y + 11 : y - 4);
      labels[name].textContent = formatValue(v, decimals);
    }
    labels.median.setAttribute("y", yM - 8);
    labels.median.textContent = formatValue(current.median, decimals);
    const out = (v) => v < dom.lo || v > dom.hi;
    svg.dataset.clamped = [current.low, current.median, current.high].some((v) => v !== null && out(v)) ? "1" : "";
  }

  // Pointer: svg-wide so a drag that leaves the slot keeps going.
  let gesture = null;
  const toValue = (e) => {
    const r = svg.getBoundingClientRect();
    return snap(L.valueAt(((e.clientY - r.top) / r.height) * GEO.h));
  };
  const inSlot = (e) => {
    const r = svg.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * GEO.w;
    return x >= L.slot.x0 && x <= L.slot.x1;
  };
  const emit = (gestureDraft) => {
    if (!gestureDraft) return;
    const next = atFloor(gestureDraft, q.series.nonNegative);
    current = next;
    onDraft(next);
    paintDraft();
  };

  svg.addEventListener("pointerdown", (e) => {
    const handle = e.target.closest?.("[data-handle]")?.dataset.handle ?? null;
    if (e.button !== 0 || (!handle && !inSlot(e))) return;
    e.preventDefault();
    svg.setPointerCapture(e.pointerId);
    gesture = { ...gestureStart(current, { handle, value: toValue(e) }), y0: e.clientY, moved: false, id: e.pointerId };
    hover.style.display = "none";
    hoverText.style.display = "none";
  });
  svg.addEventListener("pointermove", (e) => {
    if (!gesture) {
      const show = inSlot(e) && e.buttons === 0;
      hover.style.display = show ? "" : "none";
      hoverText.style.display = show ? "" : "none";
      if (show) {
        const v = toValue(e);
        const y = L.yAt(v);
        hover.setAttribute("y1", y);
        hover.setAttribute("y2", y);
        hoverText.setAttribute("y", y + 3.5);
        hoverText.textContent = formatValue(v, decimals);
      }
      return;
    }
    if (!gesture.moved && Math.abs(e.clientY - gesture.y0) < DRAG_PX) return;
    gesture.moved = true;
    emit(gestureMove(gesture, current, toValue(e), decimals));
  });
  const finish = (e, cancelled) => {
    if (!gesture || e.pointerId !== gesture.id) return;
    const g = gesture;
    gesture = null;
    if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId);
    if (!cancelled) emit(gestureEnd(g, current, g.moved));
  };
  svg.addEventListener("pointerup", (e) => finish(e, false));
  svg.addEventListener("pointercancel", (e) => finish(e, true));
  svg.addEventListener("pointerleave", () => {
    if (gesture) return;
    hover.style.display = "none";
    hoverText.style.display = "none";
  });

  // Keys on a handle: Up and Down by one step, ten with Shift. Left and Right stay with the sheet.
  svg.addEventListener("keydown", (e) => {
    const handle = e.target.closest?.("[data-handle]")?.dataset.handle;
    if (!handle || !current || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const dir = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1) * q.step;
    const eff = { low: current.low ?? current.median, median: current.median, high: current.high ?? current.median };
    const v = snap(eff[handle] + dir);
    emit(gestureMove({ mode: handle }, current, v, decimals));
  });

  hover.style.display = "none";
  hoverText.style.display = "none";
  paintDraft();
  host.appendChild(svg);

  return {
    svg,
    /** The Draft changed somewhere else, such as a field. */
    update(next) {
      current = next;
      paintDraft();
    },
    destroy() {
      svg.remove();
    },
  };
}
