// How the page gets its data: the core files before the first frame, the optional ones that arrive late or on demand,
// and what each does once it is in. docs/DATA_CONTRACTS.md, "Browser extension API", is the contract;
// app/coreFiles.js reads the files and app/loader.js asks for them.
import { prepareWorld, attachResources } from "../world.js";
import { esc } from "../format.js";
import { createOptionalFiles, loadRequired, RETRY_MS } from "./coreFiles.js";

const REQUIRED_CORE = ["world", "cities", "nation"];
// The map starts without these. docs/DATA_CONTRACTS.md, "Browser extension API", under Data.
export const OPTIONAL_CORE = ["lenses", "sources", "resources", "states"];
const OPTIONAL_LABEL = { lenses: "Lenses", sources: "Sources", resources: "Resources", states: "State details" };

// Optional data files (docs/DATA_CONTRACTS.md). Small map-layer files are fetched right after the first frame; the
// others only when something asks for them (app.loadData(name)). A missing file (404) loads as null.
const EAGER_DATA = ["infrastructure", "military", "wonders", "trade"];
const DATA_NAME = /^[a-z0-9_-]+$/;
export const SPLASH_TEXT = "Surveying the land…";

/** The splash says the server could not be reached, and asks again after a back-off or when the visitor presses the button. */
export function waitToRetry(failures, attempt, el = document.getElementById("loading")) {
  const { name, error } = failures[0];
  el.classList.add("error");
  el.innerHTML = `<div><p>Could not reach the server, retrying… (${esc(`data/${name}.json: ${error}`)})</p>
    <button type="button" class="btn" data-pr="boot-retry">Try now</button></div>`;
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      el.classList.remove("error");
      el.textContent = SPLASH_TEXT;
      resolve();
    };
    const timer = setTimeout(done, RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]);
    el.querySelector("button").onclick = done;
  });
}

/**
 * Asks for every core file at once: the required ones (the page waits for them, retrying a failure through `pause`) and
 * the optional ones beside them, so a slow one costs the page nothing it was not already waiting for. A file that
 * arrives late waits for `markReady()` (the end of boot) before `onLate(name, value)` applies it.
 * Resolves {world, cities, nation, values: {lenses, sources, resources, states}, optional}. A required file that is
 * missing throws BuildMissing.
 */
export async function loadCore({ loader, onLate, pause = waitToRetry }) {
  const load = (name) => loader.load(`data/${name}.json`, { optional: true, keep: true });
  let markReady;
  const ready = new Promise((resolve) => (markReady = resolve));
  const optional = createOptionalFiles({
    load,
    onFailed: (name, error, attempts) => console.warn(`data/${name}.json did not load (try ${attempts})`, error),
    onLoaded: (name, value) => ready.then(() => onLate(name, value)),
  });
  const [[world, cities, nation], values] = await Promise.all([
    loadRequired(load, REQUIRED_CORE, pause),
    optional.start(OPTIONAL_CORE),
  ]).catch((err) => {
    optional.stop();
    throw err;
  });
  return { world, cities, nation, values, optional, markReady };
}

/**
 * The data the page runs on, in one record the modules read at call time (a late file replaces `resources`, `states`
 * or fills `lenses` and `sources` in place): {world, cities, nation, w (the prepared world), lenses ({vintage, groups,
 * lenses}), sources, resources, states, lensById, cityById, failed(name)}. The Almanac reads it too.
 */
export function createModel({ world, cities, nation, values, optional }) {
  const lenses = values.lenses && Array.isArray(values.lenses.lenses) ? values.lenses : { vintage: "", groups: [], lenses: [] };
  return {
    world, cities, nation, lenses,
    sources: Array.isArray(values.sources) ? values.sources : [], // filled in place if it arrives late
    w: prepareWorld(world, cities, { resources: values.resources }),
    resources: values.resources,
    states: Array.isArray(values.states) ? values.states : null,
    lensById: new Map(lenses.lenses.map((l) => [l.id, l])),
    cityById: new Map(cities.map((c) => [c.id, c])),
    failed: (name) => optional.failed(name),
  };
}

/**
 * app.loadData(name): loads data/<name>.json once it has answered. Resolves null when the file is missing; rejects when
 * the request failed, and the next call asks again. The answer goes to app.data[name] and, the first time, to the "data" event.
 */
export function createDataLoader({ loader, app, events }) {
  const loaded = new Set(); // names whose answer is in app.data
  return async function loadData(name) {
    if (!DATA_NAME.test(String(name))) throw new Error(`loadData: bad name "${name}"`);
    const answer = await loader.load(`data/${name}.json`, { optional: true, keep: true });
    if (answer.status === "failed") throw new Error(`data/${name}.json: ${answer.error}`);
    if (!loaded.has(name)) {
      loaded.add(name);
      app.data[name] = answer.status === "ok" ? answer.value ?? null : null;
      events.emit("data", { name, data: app.data[name] });
    }
    return app.data[name];
  };
}

/**
 * Small optional map-layer files load once the first frame is on screen (extensions can await app.loadData).
 * A timer backs up the frame callback, which never fires while the page is in a background tab.
 */
export function loadEagerFiles(loadData) {
  let kicked = false;
  const kick = () => {
    if (kicked) return;
    kicked = true;
    for (const n of EAGER_DATA) loadData(n).catch((err) => console.warn(`data/${n}.json did not load`, err));
  };
  requestAnimationFrame(() => setTimeout(kick, 0));
  setTimeout(kick, 400);
}

/**
 * A core file the page started without, now arrived (createOptionalFiles): each puts it where the page would have had it.
 * deps: {model, app, state, optional, lens (app/lens.js), renderer, requestDraw, selection, parts}. `parts` holds what
 * boot builds after this module: reports, search, syncResBtn, toast.
 * Returns {adopt(name, value), needs(name)}.
 */
export function createLateFiles({ model, app, state, optional, lens, renderer, requestDraw, selection, parts }) {
  const { w } = model;
  const adopters = {
    lenses(file) {
      if (!Array.isArray(file?.lenses)) return;
      model.lenses.vintage = file.vintage ?? "";
      for (const g of file.groups ?? []) if (!model.lenses.groups.some((x) => x.id === g.id)) model.lenses.groups.push(g);
      // A lens an extension registered under the same id stays.
      for (const l of file.lenses) {
        if (model.lensById.has(l.id)) continue;
        try {
          lens.registerLens(l);
        } catch (err) {
          console.warn(`lens "${l.id}" from data/lenses.json was not added`, err);
        }
      }
      parts.reports.update({ lensVintage: model.lenses.vintage });
    },
    sources(list) {
      if (Array.isArray(list)) model.sources.push(...list);
    },
    resources(file) {
      if (!attachResources(w, file)) return;
      model.resources = file;
      app.data.resources = file;
      state.showResources = true;
      parts.syncResBtn();
      renderer.dropCache();
      requestDraw();
    },
    states(list) {
      if (!Array.isArray(list)) return;
      model.states = list;
      app.data.states = list;
      parts.search.setStates(w.raw.states.map((s, i) => ({ name: list[i]?.name || s.name, abbr: s.abbr, population: list[i]?.population })));
      parts.reports.update({ states: list });
      if (state.selectedState != null) app.panels.state(state.selectedState, selection.panelCtx());
    },
  };
  function adopt(name, value) {
    if (value == null) return;
    try {
      adopters[name](value);
      parts.toast(`${OPTIONAL_LABEL[name]} loaded.`);
    } catch (err) {
      console.warn(`data/${name}.json arrived but could not be used`, err);
    }
  }
  /** A feature that needs a core file the page started without says so and asks for it again now. True while it is failing. */
  function needs(name) {
    if (!optional.failed(name)) return false;
    parts.toast(`${OPTIONAL_LABEL[name]} did not load. Trying again…`);
    optional.retry(name);
    return true;
  }
  return { adopt, needs };
}

/** The toast for optional files that failed before the first frame. */
export function failedAtBootText(optional) {
  const failed = OPTIONAL_CORE.filter((name) => optional.failed(name));
  return failed.length ? `${failed.map((name) => OPTIONAL_LABEL[name]).join(", ")} did not load. Trying again…` : null;
}
