import { afterEach } from "node:test";
import { memoryStorage } from "../../storage.js";
import { normalizeTurn } from "./data.js";
import { createDrafts } from "./drafts.js";

const VOID = new Set(["input", "img", "br", "hr", "link", "meta"]);
const NAMED = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: "\u00a0" };

const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, name) => {
    if (name[0] === "#") return String.fromCodePoint(name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
    return NAMED[name.toLowerCase()] ?? m;
  });

const kebab = (s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** What a browser's number field reads for typed `text`: text that is not a number, such as a lone "-", reads as "" with `badInput`. */
export function numberFieldReads(text) {
  const badInput = text.trim() !== "" && !Number.isFinite(Number(text));
  return { value: badInput ? "" : text, badInput };
}

class Text {
  constructor(data) {
    this.data = data;
    this.parentNode = null;
  }
  get textContent() {
    return this.data;
  }
}

function parseSelector(selector) {
  return selector.split(",").map((part) => {
    const s = part.trim();
    if (/\s/.test(s.replace(/\[[^\]]*\]/g, ""))) throw new Error(`fake dom: no combinators in "${selector}"`);
    const compound = { tag: null, classes: [], attrs: [] };
    let rest = s;
    const tag = /^[a-z][\w-]*/i.exec(rest);
    if (tag) {
      compound.tag = tag[0].toUpperCase();
      rest = rest.slice(tag[0].length);
    }
    while (rest) {
      let m;
      if ((m = /^\.([\w-]+)/.exec(rest))) compound.classes.push(m[1]);
      else if ((m = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest))) compound.attrs.push([m[1], m[2] ?? m[3] ?? m[4] ?? null]);
      else throw new Error(`fake dom: cannot read "${selector}" at "${rest}"`);
      rest = rest.slice(m[0].length);
    }
    return compound;
  });
}

class Event {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = true;
    this.defaultPrevented = false;
    Object.assign(this, init);
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
}

class Target {
  constructor() {
    this.handlers = new Map();
  }
  addEventListener(type, fn, options) {
    const capture = options === true || options?.capture === true;
    const list = this.handlers.get(type) ?? [];
    if (!list.some((h) => h.fn === fn && h.capture === capture)) list.push({ fn, capture });
    this.handlers.set(type, list);
  }
  removeEventListener(type, fn, options) {
    const capture = options === true || options?.capture === true;
    this.handlers.set(type, (this.handlers.get(type) ?? []).filter((h) => !(h.fn === fn && h.capture === capture)));
  }
  run(event, capture) {
    event.currentTarget = this;
    for (const h of [...(this.handlers.get(event.type) ?? [])]) if (h.capture === capture) h.fn(event);
  }
}

export class Element extends Target {
  constructor(doc, tag) {
    super();
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
    this.attrs = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this.style = {};
    this.scrollTop = 0;
    this.dataset = new Proxy({}, {
      get: (_, key) => (typeof key === "string" ? this.attrs.get(`data-${kebab(key)}`) : undefined),
      set: (_, key, value) => (this.setAttribute(`data-${kebab(key)}`, value), true),
      has: (_, key) => this.attrs.has(`data-${kebab(String(key))}`),
      deleteProperty: (_, key) => (this.attrs.delete(`data-${kebab(String(key))}`), true),
    });
  }
  get children() {
    return this.childNodes.filter((n) => n instanceof Element);
  }
  get className() {
    return this.attrs.get("class") ?? "";
  }
  set className(v) {
    this.attrs.set("class", String(v));
  }
  get classList() {
    const names = () => this.className.split(/\s+/).filter(Boolean);
    const set = (list) => (this.className = list.join(" "));
    return {
      add: (c) => names().includes(c) || set([...names(), c]),
      remove: (c) => set(names().filter((x) => x !== c)),
      contains: (c) => names().includes(c),
      toggle: (c, force) => {
        const on = force ?? !names().includes(c);
        if (on) this.classList.add(c);
        else this.classList.remove(c);
        return on;
      },
    };
  }
  get hidden() {
    return this.attrs.has("hidden");
  }
  set hidden(v) {
    if (v) this.attrs.set("hidden", "");
    else this.attrs.delete("hidden");
  }
  get disabled() {
    return this.attrs.has("disabled");
  }
  set disabled(v) {
    if (v) this.attrs.set("disabled", "");
    else this.attrs.delete("disabled");
  }
  get value() {
    return this._value ?? this.attrs.get("value") ?? "";
  }
  set value(v) {
    this._value = String(v);
    this._badInput = false;
  }
  get validity() {
    return { badInput: !!this._badInput };
  }
  get checked() {
    return this._checked ?? this.attrs.has("checked");
  }
  set checked(v) {
    this._checked = !!v;
  }
  set tabIndex(v) {
    this.attrs.set("tabindex", String(v));
  }
  get isConnected() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    return n === this.ownerDocument;
  }
  get textContent() {
    return this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(v) {
    this.replaceChildren(new Text(String(v)));
  }
  set innerHTML(html) {
    this.replaceChildren(...parseHtml(this.ownerDocument, html));
  }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k) {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k) {
    this.attrs.delete(k);
  }
  hasAttribute(k) {
    return this.attrs.has(k);
  }
  adopt(node) {
    node.parentNode?.childNodes.splice(node.parentNode.childNodes.indexOf(node), 1);
    node.parentNode = this;
    return node;
  }
  appendChild(node) {
    this.childNodes.push(this.adopt(node));
    return node;
  }
  append(...nodes) {
    for (const n of nodes) this.appendChild(typeof n === "string" ? new Text(n) : n);
  }
  prepend(...nodes) {
    this.childNodes.unshift(...nodes.map((n) => this.adopt(n)));
  }
  remove() {
    this.parentNode?.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1);
    this.parentNode = null;
  }
  replaceChildren(...nodes) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  insertAdjacentHTML(where, html) {
    if (where !== "beforeend") throw new Error("fake dom: only beforeend");
    this.append(...parseHtml(this.ownerDocument, html));
  }
  contains(node) {
    for (let n = node; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  matches(selector) {
    return parseSelector(selector).some((c) =>
      (!c.tag || c.tag === this.tagName) &&
      c.classes.every((k) => this.classList.contains(k)) &&
      c.attrs.every(([k, v]) => (v === null ? this.attrs.has(k) : this.attrs.get(k) === v)));
  }
  closest(selector) {
    for (let n = this; n instanceof Element; n = n.parentNode) if (n.matches(selector)) return n;
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  hasPointerCapture() {
    return false;
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  /** An inert element, or one inside an inert one, takes nothing a visitor does. */
  get inert() {
    for (let n = this; n instanceof Element; n = n.parentNode) if (n.attrs.has("inert")) return true;
    return false;
  }
  /** What a visitor does with a pointer: an event of `type` at client coordinates, as one pointer would send. */
  pointer(type, init) {
    if (this.inert) return;
    this.dispatchEvent(new Event(type, { button: 0, pointerId: 1, buttons: 0, ...init }));
  }
  dispatchEvent(event) {
    event.target = this;
    const path = [];
    for (let n = this; n; n = n.parentNode) path.push(n);
    const doc = path.at(-1) === this.ownerDocument ? this.ownerDocument : null;
    doc?.run(event, true);
    for (const n of path) if (n !== doc) n.run(event, false);
    if (doc) doc.run(event, false);
    return !event.defaultPrevented;
  }
  /** What a visitor does: press a control. A disabled or inert control takes no click. */
  click() {
    if (this.disabled || this.inert) return;
    this.dispatchEvent(new Event("click"));
  }
  /** What a visitor does: put `text` in a field, as one `input` event. An inert field takes nothing. */
  enter(text) {
    if (this.inert) return;
    const read = (this.type ?? this.attrs.get("type")) === "number" ? numberFieldReads(text) : { value: text, badInput: false };
    this.value = read.value;
    this._badInput = read.badInput;
    this.ownerDocument.activeElement = this;
    this.dispatchEvent(new Event("input"));
  }
  /** What a visitor does: leave a field. */
  blur() {
    this.dispatchEvent(new Event("change"));
    this.ownerDocument.activeElement = null;
  }
  /** What a visitor does: send a form. */
  submit() {
    if (this.inert) return;
    this.dispatchEvent(new Event("submit"));
  }
  press(key) {
    if (this.inert) return;
    this.dispatchEvent(new Event("keydown", { key }));
  }
  /** What a visitor does: tick or untick a box. */
  check(on = true) {
    if (this.inert) return;
    this.checked = on;
    this.dispatchEvent(new Event("change"));
  }
}

function parseHtml(doc, html) {
  const root = new Element(doc, "template");
  const stack = [root];
  const token = /<!--[\s\S]*?-->|<\/([a-z][\w-]*)\s*>|<([a-z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/gi;
  for (const [all, close, open, attrText, selfClose, text] of html.matchAll(token)) {
    const top = stack.at(-1);
    if (text !== undefined) top.appendChild(new Text(decode(text)));
    else if (close) {
      const at = stack.findLastIndex((e) => e.tagName === close.toUpperCase());
      if (at > 0) stack.length = at;
    } else if (open) {
      const el = new Element(doc, open);
      for (const [, k, dq, sq, bare] of attrText.matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        el.setAttribute(k, decode(dq ?? sq ?? bare ?? ""));
      }
      top.appendChild(el);
      if (!VOID.has(open.toLowerCase()) && !selfClose) stack.push(el);
    } else if (!all.startsWith("<!--")) throw new Error(`fake dom: cannot read ${all}`);
  }
  return [...root.childNodes];
}

class Document extends Target {
  constructor() {
    super();
    this.childNodes = [];
    this.activeElement = null;
    this.body = new Element(this, "body");
    this.body.parentNode = this;
    this.childNodes.push(this.body);
    this.ownerDocument = this;
  }
  createElement(tag) {
    return new Element(this, tag);
  }
  createElementNS(_ns, tag) {
    return new Element(this, tag);
  }
}

/** A document that runs the sheet's own code: HTML in, selectors, events that bubble, a document-level listener. */
export function createDocument() {
  return new Document();
}

// --- storage, the clock, a Turn -----------------------------------------------------------------------------------

/** A Storage that remembers every value it was ever given, so a test can look for one that must never be stored. */
export function recordingStorage() {
  const store = memoryStorage();
  const written = [];
  return {
    written,
    get length() { return store.length; },
    key: store.key,
    getItem: store.getItem,
    setItem: (k, v) => {
      written.push(`${k}=${v}`);
      store.setItem(k, v);
    },
    removeItem: store.removeItem,
  };
}

/** A Storage that refuses every call, as a browser in private mode does. */
export function refusingStorage() {
  const refuse = () => {
    throw new Error("storage refused");
  };
  return { get length() { return refuse(); }, key: refuse, getItem: refuse, setItem: refuse, removeItem: refuse };
}

/**
 * Browser globals for the tests of one file. Call it once at the top of the file with every global the file sets: the
 * real ones are put back after each test. Returns `set(name, value)`; `set.remove(name)` deletes the global; `set.deny(name)` makes reading the global throw a
 * SecurityError, as `localStorage` does when a browser blocks site data. `restoreWith` registers the restore; the default
 * is node:test's afterEach, a test that has its own `t` passes `(fn) => t.after(fn)`.
 */
export function swapGlobals(names, restoreWith = afterEach) {
  const real = new Map(names.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  restoreWith(() => {
    for (const [k, descriptor] of real) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete globalThis[k];
    }
  });
  const set = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  set.remove = (k) => delete globalThis[k];
  set.deny = (k) =>
    Object.defineProperty(globalThis, k, {
      configurable: true,
      get() {
        throw new DOMException("denied", "SecurityError");
      },
    });
  return set;
}

/**
 * A fresh page for the sheet: a fake document with an empty dock in it, a location, a history, and empty local and
 * session storage, all set through `set` from swapGlobals. `app` is the part of the extension API the sheet reads.
 */
export function fakePage(set, { location = { pathname: "/", search: "", hash: "" }, history = { state: null, pushState() {}, replaceState() {} } } = {}) {
  const doc = createDocument();
  set("document", doc);
  set("location", location);
  set("history", history);
  set("localStorage", recordingStorage());
  set("sessionStorage", recordingStorage());
  const dock = doc.createElement("div");
  doc.body.appendChild(dock);
  const app = { mode: null, setMode() {}, ui: { dock: () => dock, undock: () => dock.replaceChildren() } };
  return { doc, dock, app };
}

export const NOW = Date.parse("2026-11-28T12:00:00.000Z");
export const LOCK = Date.parse("2026-11-30T05:00:00.000Z");

export const gasQuestion = (code, extra = {}) => {
  const history = [];
  let day = Date.parse("2024-12-02T00:00:00Z");
  for (let i = 0; i < 60; i++, day += 7 * 86400000) history.push({ period: new Date(day).toISOString().slice(0, 10), value: 3 + (i % 5) * 0.05 });
  return {
    id: `EIA-${code}/2027-01-25`, period: "2027-01-25", scale: 0.1, history,
    series: { id: `EIA-${code}`, source: "eia", source_name: "EIA gasoline prices", label: "Regular gasoline price", non_negative: true, place: { kind: "state", id: "06", name: `State ${code}`, state: code }, unit: "dollars per gallon", decimals: 3, adjustment: "NSA", cadence: "weekly", week_ends: "Monday" },
    release: { id: "eia-2027-01-26", at: "2027-01-26T15:00:00.000Z" },
    naive: { value: 3.1, period: "2027-01-18", seasonal_year: 2026, years_back: 1 },
    spread: { low: 3.0, median: 3.1, high: 3.25 },
    ...extra,
  };
};

/** The Turn's packet as the file holds it, for a fetch that serves it. */
export function turnPacket(codes = ["CA", "FL", "OH"], extra = {}) {
  return {
    turn: "2026-W49", lock_at: new Date(LOCK).toISOString(), as_of: new Date(NOW).toISOString(), seed: "x", featured: [], releases: [],
    questions: codes.map((c) => gasQuestion(c, extra[c])),
  };
}

export const turnOf = (codes, extra) => normalizeTurn(turnPacket(codes, extra));

export function draftBook(storage = recordingStorage()) {
  return createDrafts({ storage, turn: "2026-W49", lockAt: LOCK, now: () => NOW });
}

/**
 * An api that records every call it gets, as [name, ...args]. A save answers with the next version for its Question,
 * starting at 7, so nothing can pass by reading a constant 1. `answers` sets what a named call answers instead.
 */
export function recordingApi(answers = {}) {
  const calls = [];
  const versions = new Map();
  const answer = (name, args, fallback) => {
    calls.push([name, ...args]);
    const a = answers[name];
    return typeof a === "function" ? a(...args) : a ?? fallback;
  };
  return {
    calls,
    named: (name) => calls.filter((c) => c[0] === name),
    signInUrl: (target) => `/auth/github?return=${encodeURIComponent(target)}`,
    async saveForecast(question, fields) {
      const version = (versions.get(question) ?? 6) + 1;
      versions.set(question, version);
      return answer("saveForecast", [question, fields], { ok: true, version, receipt: `${version}ab9`.padEnd(64, "0") });
    },
    async deleteForecast(question) {
      return answer("deleteForecast", [question], { ok: true, version: (versions.get(question) ?? 6) + 1 });
    },
    async register(name) {
      return answer("register", [name], { ok: true, session: { player: { id: "p1", kind: "human", name }, signedIn: true, hasSavedForecast: false } });
    },
    async session() {
      return answer("session", [], { ok: true, session: { player: null, signedIn: false, hasSavedForecast: false } });
    },
    async forecasts(turn) {
      return answer("forecasts", [turn], { ok: true, forecasts: [] });
    },
    async agents() {
      return answer("agents", [], { ok: true, agents: [] });
    },
    async createAgent(name, attested) {
      return answer("createAgent", [name, attested], { ok: true, agent: { id: "a1", name, createdAt: "2026-11-28T00:00:00.000Z", retiredAt: null }, token: "TOKEN-never-stored-0123456789" });
    },
    async rotateAgent(id) {
      return answer("rotateAgent", [id], { ok: true, agent: { id, name: "Bot", createdAt: "2026-11-28T00:00:00.000Z", retiredAt: null }, token: "ROTATED-never-stored-9876543210" });
    },
    async retireAgent(id) {
      return answer("retireAgent", [id], { ok: true, agent: { id, name: "Bot", createdAt: "2026-11-28T00:00:00.000Z", retiredAt: "2026-11-28T01:00:00.000Z" } });
    },
    async agentForecasts(id, turn) {
      return answer("agentForecasts", [id, turn], { ok: true, forecasts: [] });
    },
    async deleteAccount() {
      return answer("deleteAccount", [], { ok: true });
    },
  };
}

/** Let every promise the sheet is waiting on settle. */
export const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

// --- Release week: the files of a locked Turn --------------------------------------------------------------------

export const PRINT_AT = Date.parse("2026-12-08T15:00:00.000Z");
export const WEEK_LOCK = Date.parse("2026-12-07T05:00:00.000Z");
export const AFTER_PRINT = Date.parse("2026-12-09T05:00:00.000Z");
export const BEFORE_PRINT = Date.parse("2026-12-08T12:00:00.000Z");

export const WEEK_PLAYER = { ada: "11111111-aaaa", bot: "22222222-bbbb", bea: "33333333-cccc", cy: "44444444-dddd" };
const ID = WEEK_PLAYER;

/** The session of a signed-in Player who has saved, and of a visitor who has not signed in. */
export const session = (id, name = "Ada") => ({ player: { id, kind: "human", name }, signedIn: true, hasSavedForecast: true });
export const SIGNED_OUT = { player: null, signedIn: false, hasSavedForecast: false };

const weekQuestion = (code, place, release, extra = {}) => ({
  ...gasQuestion(code, extra),
  id: `EIA-${code}/2026-12-07`, period: "2026-12-07", release,
  series: { ...gasQuestion(code).series, place },
});

/**
 * The files of 2026-W50 as the pipeline writes them: three Questions in two Releases, a dump of three Players, scores with
 * the first Release landed, the League and the Turn's changes. `over` replaces any file whole.
 */
export function weekFiles(over = {}) {
  const eia = { id: "eia-2026-12-08", at: new Date(PRINT_AT).toISOString() };
  const dol = { id: "dol_claims-2026-12-05", at: "2026-12-11T13:30:00.000Z" };
  const packet = {
    turn: "2026-W50", lock_at: new Date(WEEK_LOCK).toISOString(), as_of: new Date(WEEK_LOCK).toISOString(), seed: "x", featured: [], releases: [],
    questions: [
      weekQuestion("BOSTON", { kind: "metro", id: "14460", name: "Boston", state: "MA" }, eia),
      weekQuestion("OH", { kind: "state", id: "39", name: "Ohio", state: "OH" }, eia),
      {
        ...weekQuestion("AR", { kind: "state", id: "05", name: "Arkansas", state: "AR" }, dol), id: "DOL-AR/2026-12-05", period: "2026-12-05", scale: 100,
        series: { id: "DOL-AR", source: "dol_claims", source_name: "DOL weekly claims", label: "Initial jobless claims", non_negative: true, place: { kind: "state", id: "05", name: "Arkansas", state: "AR" }, unit: "initial claims", decimals: 0, adjustment: "NSA", cadence: "weekly", week_ends: "Saturday" },
        naive: { value: 2000, period: "2026-11-28", seasonal_year: 2025, years_back: 1 }, spread: { low: 1800, median: 2000, high: 2300 },
        history: gasQuestion("AR").history.map((h) => ({ ...h, value: Math.round(h.value * 640) })),
      },
    ],
  };
  const fc = (player, question, low, median, high, extra = {}) => ({
    player, question, low, median, high, model: null, rationale: null, receipt: "ab", server_time: "2026-12-02T12:00:00.000Z", version: 1, ...extra,
  });
  const dump = {
    lock_at: packet.lock_at, questions: packet.questions.map((q) => q.id),
    forecasts: [
      fc(ID.ada, "EIA-BOSTON/2026-12-07", 2.9, 3.0, 3.1),
      fc(ID.ada, "EIA-OH/2026-12-07", 3.5, 3.6, 3.7),
      fc(ID.bot, "EIA-BOSTON/2026-12-07", 3.0, 3.1, 3.2, { model: "claude-opus-5, web search on", rationale: "Gas moves slowly." }),
      fc(ID.bea, "EIA-OH/2026-12-07", 3.0, 3.1, 3.2),
      fc(ID.bea, "DOL-AR/2026-12-05", 1800, 2000, 2200),
    ],
  };
  const sq = (id, series, period, status, extra = {}) => ({
    id, series, period, scale: 0.1, status,
    naive: { value: 3.1, score: status === "settled" ? 0.2 : null, points: 0 },
    spread: { low: 3.0, median: 3.1, high: 3.25, score: status === "settled" ? 0.1 : null, points: status === "settled" ? 50 : 0 },
    ...extra,
  });
  const scores = {
    turn: "2026-W50", lock_at: packet.lock_at,
    questions: [
      sq("EIA-BOSTON/2026-12-07", "EIA-BOSTON", "2026-12-07", "settled", { print: 3.0 }),
      sq("EIA-OH/2026-12-07", "EIA-OH", "2026-12-07", "settled", { print: 3.9 }),
      sq("DOL-AR/2026-12-05", "DOL-AR", "2026-12-05", "pending"),
    ],
    players: {
      [ID.ada]: { n: 2, points: 25.5, skips: [], forecasts: {
        "EIA-BOSTON/2026-12-07": { low: 2.9, median: 3.0, high: 3.1, score: 0.0133, points: -14.5 },
        "EIA-OH/2026-12-07": { low: 3.5, median: 3.6, high: 3.7, score: 0.3, points: 40 },
      } },
      [ID.bot]: { n: 1, points: 60, skips: ["EIA-OH/2026-12-07"], forecasts: { "EIA-BOSTON/2026-12-07": { low: 3.0, median: 3.1, high: 3.2, score: 0.1, points: 60 } } },
      [ID.bea]: { n: 1, points: -10, skips: ["EIA-BOSTON/2026-12-07"], forecasts: { "EIA-OH/2026-12-07": { low: 3.0, median: 3.1, high: 3.2, score: 0.5, points: -10 } } },
    },
  };
  const row = (id, name, kind, rank, extra = {}) => ({
    id, name, kind, owner: null, operator_run: false, retired: false, points: 0, n: 2, standing: 0.1, provisional: true, rank,
    title: "Settler", excluded: false, governs: [], golden_age: null, ...extra,
  });
  const league = {
    through: "2026-W50",
    baselines: [
      { id: "naive", name: "Naive", kind: "baseline", points: 0, n: 3, standing: 0 },
      { id: "spread", name: "Spread", kind: "baseline", points: 100, n: 3, standing: 3.3 },
    ],
    players: [
      row(ID.bot, "Bot", "agent", 1, { owner: "Ada", points: 60 }),
      row(ID.ada, "Ada", "human", 2, { points: 25.5, title: "Warlord", golden_age: { since: "2026-W48", turns: 3 } }),
      row(ID.bea, "Bea", "human", 3, { points: -10, title: "Chieftain" }),
    ],
    governors: {},
  };
  const changes = {
    turn: "2026-W50", titles: [{ player: ID.ada, from: "Settler", to: "Warlord" }, { player: ID.bea, from: "Settler", to: "Chieftain" }],
    governors: [], golden_ages: { started: [{ player: ID.ada, since: "2026-W48" }], ended: [] },
  };
  return { packet, dump, scores, league, changes, ...over };
}
