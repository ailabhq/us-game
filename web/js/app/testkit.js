// Stand-ins for the page that let the boot modules run in Node: a document of elements that remember what was done to
// them, a window, a frame queue, a small world on the real hex grid, and the data files read from web/data.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { makeGrid } from "../hex.js";
import { swapGlobals } from "../ext/predict/testkit.js";

/** A canvas 2D context that records every call and accepts any property. */
export function recordingContext() {
  const calls = [];
  const props = {};
  return new Proxy({ calls }, {
    get: (t, k) => (k in t ? t[k] : k in props ? props[k] : String(k).startsWith("create") ? () => ({ addColorStop() {} }) : k === "measureText" ? (text) => ({ width: String(text).length * 6 }) : (...args) => void calls.push([k, ...args])),
    set: (t, k, v) => ((props[k] = v), true),
  });
}

export class El {
  constructor(id = "", tag = "div") {
    this.id = id;
    this.tagName = tag.toUpperCase();
    this.hidden = false;
    this.className = "";
    this.textContent = "";
    this.innerHTML = "";
    this.width = 0;
    this.height = 0;
    this.children = [];
    this.dataset = {};
    this.style = { setProperty() {} };
    this.attrs = new Map();
    this.handlers = new Map();
    this.classes = new Set();
    this.removed = false;
    this.ctx = null;
    this.classList = {
      add: (c) => this.classes.add(c),
      remove: (c) => this.classes.delete(c),
      toggle: (c, on) => (on ?? !this.classes.has(c) ? this.classes.add(c) : this.classes.delete(c)),
      contains: (c) => this.classes.has(c),
    };
  }
  addEventListener(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
  }
  /** Runs the handlers for `type` with an event carrying `init`; returns the event. */
  fire(type, init = {}) {
    const e = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...init };
    for (const fn of this.handlers.get(type) ?? []) fn(e);
    return e;
  }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  hasAttribute(k) { return this.attrs.has(k); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  appendChild(c) { this.children.push(c); return c; }
  remove() { this.removed = true; }
  focus() {}
  click() { this.onclick?.(); }
  setPointerCapture() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: this.width, height: this.height }; }
  getContext() { return (this.ctx ??= recordingContext()); }
}

/**
 * Installs the page globals the modules read and puts the real ones back when test `t` ends. Returns the page:
 * {doc, win, el(id), frames: {run(now)}, location, history, mobile(on)}.
 */
export function installPage(t, { width = 1600, height = 900, mobile = false, search = "", hash = "" } = {}) {
  const names = [
    "document", "window", "location", "history", "matchMedia", "requestAnimationFrame", "innerWidth", "innerHeight",
    "requestIdleCallback", "cancelIdleCallback", "Path2D",
  ];
  const set = swapGlobals(names, (restore) => t.after(restore));

  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) els.set(id, new El(id));
    return els.get(id);
  };
  el("city-panel").hidden = true; // index.html ships it hidden
  const doc = el("document");
  Object.assign(doc, {
    body: new El("body", "body"), hidden: false, activeElement: null,
    getElementById: el,
    createElement: (tag) => new El("", tag),
    querySelector: () => null,
  });
  const win = el("window");
  Object.assign(win, { devicePixelRatio: 1, innerWidth: width, innerHeight: height });
  const location = { pathname: "/", search, hash };
  const write = (history, args) => {
    history.pushed.push(args);
    const url = String(args[2] ?? "");
    location.hash = url.includes("#") ? url.slice(url.indexOf("#")) : ""; // what a browser does to location
  };
  const history = { pushed: [], pushState(...a) { write(this, a); }, replaceState(...a) { write(this, a); } };
  const page = { doc, win, el, mobile, location, history };
  const queue = [];
  page.frames = {
    get pending() { return queue.length; },
    /** Runs the frame callbacks queued so far, as one animation frame at `now` ms. */
    run(now = 16) {
      const run = queue.splice(0);
      for (const fn of run) fn(now);
      return run.length;
    },
  };
  set("document", doc);
  set("window", win);
  set("location", page.location);
  set("history", page.history);
  set("innerWidth", width);
  set("innerHeight", height);
  set("matchMedia", (q) => ({ matches: /max-width: 700px/.test(q) ? page.mobile : false }));
  set("requestAnimationFrame", (fn) => queue.push(fn));
  set("Path2D", class { constructor() { return new Proxy(this, { get: (o, k) => (k in o ? o[k] : () => {}) }); } });
  set.remove("requestIdleCallback");
  set.remove("cancelIdleCallback");
  return page;
}

/**
 * A small world on the real hex grid: `cols` x `rows` cells, with the cells in `land` {c0, c1, r0, r1} owned by state 0.
 * Shaped like prepareWorld's output as far as the boot modules read it.
 */
export function smallWorld({ cols = 30, rows = 20, radius = 10, land = { c0: 8, c1: 21, r0: 5, r1: 14 } } = {}) {
  const grid = makeGrid({ radius, cols, rows });
  const owner = new Int16Array(grid.size).fill(-1);
  for (let r = land.r0; r <= land.r1; r++) for (let c = land.c0; c <= land.c1; c++) owner[r * cols + c] = 0;
  const width = cols * grid.W, height = rows * grid.H;
  return {
    world: { width, height },
    w: { grid, raw: { owner, states: [{ name: "Landia", abbr: "LA", fips: "99" }], width, height }, cityByCell: new Map(), resources: null },
  };
}

const DATA = new URL("../../data/", import.meta.url);

/** A loader (app/loader.js) that answers from web/data; `override[name]` replaces a file's answer. Records every ask in `asked`. */
export function dataLoader(override = {}) {
  const asked = [];
  return {
    asked,
    async load(url) {
      asked.push(url);
      const name = url.replace(/^data\//, "").replace(/\.json$/, "");
      if (name in override) return typeof override[name] === "function" ? override[name]() : override[name];
      try {
        return { status: "ok", value: JSON.parse(await readFile(fileURLToPath(new URL(`${name}.json`, DATA)), "utf8")) };
      } catch {
        return { status: "missing" };
      }
    },
  };
}

/** What the renderer paints with, as recorders: `calls.static` holds each static render, `calls.banners` the banner passes. */
export function stubPaint() {
  const calls = { static: [], banners: 0, overlays: [] };
  return {
    calls,
    paint: {
      drawStatic: (_ctx, vp, _w, o) => calls.static.push({ vp, lens: o.lens?.id ?? null }),
      drawOverlay() {},
      drawBanners: () => (calls.banners++, []),
      drawHighlight() {},
      drawOverlays: (_ctx, _cam, list) => calls.overlays.push(list.map((o) => o.name)),
      isAnimating: () => false,
      OCEAN_BG: "#012",
    },
  };
}

/**
 * The page's widgets (the parts that build DOM), each a recorder. `made` holds the one of each kind boot built, so a test
 * reads what the page asked of it: made.dock.rendered, made.search.states, made.toggles, ...
 */
export function fakeWidgets() {
  const made = { panels: [], swipe: null };
  const widgets = {
    Minimap: class {
      constructor(el, w, cam, onJump) {
        Object.assign(this, { onJump, draws: 0, rebuilds: 0 });
        made.minimap = this;
      }
      draw() { this.draws++; }
      rebuild() { this.rebuilds++; }
    },
    initPedia: (data) => (made.pedia = { data, isOpen: false, opened: [], open(page) { this.opened.push(page); this.isOpen = true; }, close() { this.isOpen = false; } }),
    initHelp: () => (made.help = { isOpen: false, toggle() { this.isOpen = !this.isOpen; }, close() { this.isOpen = false; } }),
    initLensDock: (opts) => (made.dock = {
      opts, rendered: [], added: [], remembered: [], settled: 0, pickerOpen: false,
      render(lens, band) { this.rendered.push([lens?.id ?? null, band]); },
      addLens(lens) { this.added.push(lens.id); },
      remember(id) { this.remembered.push(id); },
      settle() { this.settled++; },
      closePicker() { this.pickerOpen = false; },
    }),
    initSearch: (opts) => (made.search = { opts, isOpen: false, focused: 0, states: null, focus() { this.focused++; }, close() { this.isOpen = false; }, setStates(s) { this.states = s; } }),
    initShare: (opts) => (made.share = { opts, isOpen: false, close() { this.isOpen = false; } }),
    initYieldReports: (opts) => (made.reports = { opts, isOpen: false, updates: [], close() { this.isOpen = false; }, update(p) { this.updates.push(p); } }),
    createUi: (app, opts) => (made.ui = { app, opts, docks: { left: 0, right: 0 }, dockWidth(side) { return this.docks[side]; }, isDockOpen(side) { return this.docks[side] > 0; } }),
    createMapToggles: (opts) => (made.toggles = { opts, isOpen: false, add() {}, list() {}, set() {}, close() { this.isOpen = false; } }),
    renderTopbar: (nation) => (made.topbar = nation),
    installSheetSwipe: (onClose) => (made.swipe = onClose),
    panels: {
      city: (city, ctx) => made.panels.push(["city", city.id, ctx]),
      state: (idx, ctx) => made.panels.push(["state", idx, ctx]),
      close: () => made.panels.push(["close"]),
    },
  };
  return { widgets, made };
}

/** Lets pending promises and file reads finish (timers stay as they are). */
export async function flush(rounds = 12) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}

/** Waits (without timers) until `cond()` holds; fails after `rounds` turns of the event loop, which a file read finishes within. */
export async function until(cond, rounds = 2000) {
  for (let i = 0; i < rounds; i++) {
    if (cond()) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error("until: the condition never held");
}

/**
 * Boots the page for real over web/data with fake widgets and stub paint, as `boot()` does in the browser. Mock timers are
 * on, so `t.mock.timers.tick(ms)` runs the page's timers. `loaderOverride[name]` replaces a core file's answer. Resolves
 * {app, page, made, loader, installed (what install(app) saw), paint, widgets}.
 */
export async function bootPage(t, { search = "", hash = "", width = 1600, height = 900, mobile = false, loaderOverride = {}, install, loadSnapshot } = {}) {
  const { boot } = await import("./boot.js");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = installPage(t, { search, hash, width, height, mobile });
  const loader = dataLoader(loaderOverride);
  const { widgets, made } = fakeWidgets();
  const stub = stubPaint();
  const seen = { install: [] };
  const { app, installing } = await boot({
    loader, widgets, paint: stub.paint,
    loadSnapshot: loadSnapshot ?? (async () => null),
    install: install ?? (async (a) => void seen.install.push(a)),
  });
  await installing;
  return { app, page, made, loader, widgets, paint: stub.calls, seen };
}

/** bootPage where the lens file fails the first time it is asked for and arrives on the retry. */
export function bootWithLateLenses(t) {
  let tries = 0;
  return bootPage(t, {
    loaderOverride: { lenses: async () => (tries++ ? dataLoader().load("data/lenses.json") : { status: "failed", error: "network" }) },
  });
}

/** The screen position (css px) of the centre of city `id`'s cell at the camera as it is. */
export function cityXY(app, id) {
  const c = app.cityById.get(id);
  return app.cam.toScreen(app.w.grid.cx(c.cell), app.w.grid.cy(c.cell));
}

/** A pointer going down and up at (x, y) on the map, as a mouse unless `pointerType` says otherwise. Fires on the page's canvas. */
export function tap(page, x, y, { pointerType = "mouse", pointerId = 1 } = {}) {
  const canvas = page.el("map");
  canvas.fire("pointerdown", { pointerId, clientX: x, clientY: y, pointerType });
  return canvas.fire("pointerup", { pointerId, clientX: x, clientY: y, pointerType });
}

/** A key going down on the window; `up` lifts it. */
export const key = (page, k, init = {}) => page.win.fire("keydown", { key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init });
export const keyUp = (page, k) => page.win.fire("keyup", { key: k });
