// The Turn runtime (turn.js) over the fake document: how a Scenario takes the dock from the live Turn, what it may write,
// and what a slow or missing packet does. The sheet's own screens are in scenario.dom.test.js and sheet.dom.test.js.
import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createTurnRuntime } from "./turn.js";
import { createDocument, NOW, recordingStorage, settle, turnPacket, weekFiles } from "./testkit.js";
import { lockName } from "./week.js";

const GLOBALS = ["document", "location", "localStorage", "sessionStorage", "history", "fetch"];
const real = new Map(GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
const realWarn = console.warn;
afterEach(() => {
  mock.timers.reset();
  console.warn = realWarn;
  for (const [k, descriptor] of real) {
    if (descriptor) Object.defineProperty(globalThis, k, descriptor);
    else delete globalThis[k];
  }
});
const set = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });

const ROOT = new URL("../../../data/game/", import.meta.url);
const WARM = JSON.parse(readFileSync(new URL("scenarios/warmup-2019.json", ROOT), "utf8"));
const LIVE_Q1 = "EIA-CA/2027-01-25";
const DRAFTS_KEY = "predict:drafts:2026-W49";

/** A request held until `release()`: a slow packet. `release(404)` answers it as a file that is not there. */
function gate() {
  let release;
  const promise = new Promise((resolve) => (release = resolve));
  return { promise, release: (status = 200) => release(status) };
}

/** Serves the Turn, the Scenario index and the committed packets. A packet with a gate waits for it. */
function serve(gates = {}, custom = null) {
  const requested = [];
  set("fetch", async (url) => {
    const path = String(url);
    requested.push(path);
    const own = custom?.(path);
    if (own) return own();
    const file = path.replace(/^data\/game\//, "");
    const status = path.startsWith("data/game/") ? (await gates[file]?.promise) ?? 200 : 404;
    let body = null;
    if (status === 200) {
      if (file === "current.json") body = { open: "2026-W49", previous: "2026-W48" };
      else if (file === "turns/2026-W49/packet.json") body = turnPacket();
      else if (existsSync(new URL(file, ROOT))) body = JSON.parse(readFileSync(new URL(file, ROOT), "utf8"));
    }
    const found = body !== null;
    return { ok: found, status: found ? 200 : 404, json: async () => body };
  });
  return requested;
}

/** The runtime over a fresh page. `scenario` is what the URL named, as index.js leaves it in `pending`; `path` is the page's path and `landing` says it was opened with no link to another view. `custom(path)` answers a request itself. */
async function boot({ gates, scenario = null, storage = recordingStorage(), path = "/", landing = false, custom = null } = {}) {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  const doc = createDocument();
  doc.head = { appendChild: (link) => (queueMicrotask(() => link.onload?.()), link) };
  set("document", doc);
  const replaced = [];
  set("location", { pathname: path, search: "", hash: "" });
  set("history", { state: null, pushState() {}, replaceState: (...a) => replaced.push(a) });
  set("localStorage", storage);
  set("sessionStorage", recordingStorage());
  const requested = serve(gates, custom);
  const dock = doc.createElement("div");
  doc.body.appendChild(dock);
  const docked = [];
  const chip = { button: null, press: () => chip.onClick() };
  const drawn = { n: 0 };
  const overlays = [];
  const app = {
    mode: null,
    setMode() {},
    w: { raw: { states: [], owner: [] }, grid: { size: 0 } },
    cityById: new Map(),
    state: { highlight: null },
    setHighlight(h) { app.state.highlight = h; },
    highlightBounds: () => null,
    fitBounds() {},
    hash: { soon() {} },
    requestDraw: () => void drawn.n++,
    registerOverlay: (overlay) => overlays.push(overlay),
    registerLens() {},
    ui: {
      dock: (_side, opts) => (docked.push(opts.label), dock),
      undock: () => dock.replaceChildren(),
      addTopButton(opts) {
        chip.onClick = opts.onClick;
        chip.button = doc.createElement("button");
        chip.button.innerHTML = '<span class="lbl"></span>';
        doc.body.appendChild(chip.button);
        return chip.button;
      },
    },
  };
  const pending = { want: null, landing, scenario, signin: null, path };
  const rt = createTurnRuntime(app, pending);
  await rt.run();
  await settle();
  return {
    rt, doc, dock, app, chip, docked, requested, storage, drawn, overlays, replaced,
    $: (selector) => dock.querySelector(selector),
    all: (selector) => dock.querySelectorAll(selector),
    title: () => dock.querySelector('[data-pr="turn"]')?.textContent ?? null,
    pick: async (id) => {
      await settle();
      dock.querySelector('[data-pr="scenarios-toggle"]').click();
      dock.querySelector(`[data-pr="scenario-open"][data-id="${id}"]`).click();
      await settle();
    },
  };
}

const typeIn = (m, text) => {
  const f = m.$('[data-pr="field-median"]');
  f.enter(text);
  f.blur();
};
const liveDraft = (m) => JSON.parse(m.storage.getItem(DRAFTS_KEY) ?? "null")?.drafts?.[LIVE_Q1]?.median ?? null;

test("a Scenario picked while another packet loads holds the dock: the sheet in it takes no input until the packet arrives", async () => {
  const gates = { "scenarios/gas-spike-2022.json": gate() };
  const m = await boot({ gates });
  m.rt.applyHash("1");
  typeIn(m, "3.111");
  assert.equal(liveDraft(m), 3.111);
  await m.pick("gas-spike-2022");

  assert.equal(m.title(), "Turn 2026-W49", "the Turn is still in the dock while the packet loads");
  assert.equal(m.$('[data-pr="busy"]').hidden, false);
  assert.match(m.$('[data-pr="busy"]').textContent, /^Loading the Scenario…$/);
  const field = m.$('[data-pr="field-median"]');
  assert.equal(field.inert, true, "its body is inert");
  field.enter("3.999");
  m.$('[data-pr="next"]').click();
  assert.equal(liveDraft(m), 3.111, "a fill typed in the window changes nothing, so none is lost to the swap");
  assert.equal(m.$('[data-pr="question"]').textContent.includes("State CA"), true, "and a click on Next went nowhere");
  assert.equal(m.rt.scenarioHash(), "gas-spike-2022");

  gates["scenarios/gas-spike-2022.json"].release();
  await settle();
  assert.equal(m.title(), "Gas spike 2022", "the packet arrived and the Scenario took the dock");
  assert.equal(m.all('[data-pr="sheet"]').length, 1);
  assert.equal(m.$('[data-pr="busy"]').hidden, true);
  assert.equal(liveDraft(m), 3.111);
});

test("a packet that does not load leaves the held sheet as it was, usable again", async () => {
  const gates = { "scenarios/gas-spike-2022.json": gate() };
  const m = await boot({ gates });
  console.warn = () => {};
  m.rt.applyHash("1");
  await m.pick("gas-spike-2022");
  assert.equal(m.$('[data-pr="field-median"]').inert, true);
  gates["scenarios/gas-spike-2022.json"].release(404);
  await settle();
  assert.equal(m.title(), "Turn 2026-W49");
  assert.equal(m.$('[data-pr="busy"]').hidden, true);
  assert.equal(m.$('[data-pr="field-median"]').inert, false);
  typeIn(m, "3.2");
  assert.equal(liveDraft(m), 3.2, "the Turn takes input again");
  assert.equal(m.rt.scenarioHash(), null);
});

test("closing the dock while a packet loads cancels the pick, so the Scenario does not open when it arrives", async () => {
  for (const close of [
    ["the sheet's ✕", (m) => m.$('[data-pr="close"]').click()],
    ["the Turn chip", (m) => m.chip.press()],
    ["a hash with no Turn", (m) => m.rt.applyHash(null)],
    ["a hash with no Scenario", (m) => m.rt.applyScenario(null)],
  ]) {
    const gates = { "scenarios/gas-spike-2022.json": gate() };
    const m = await boot({ gates });
    m.rt.applyHash("1");
    await m.pick("gas-spike-2022");
    close[1](m);
    assert.equal(m.rt.scenarioHash(), null, `${close[0]}: the pick is gone from the hash`);
    gates["scenarios/gas-spike-2022.json"].release();
    await settle();
    assert.equal(m.all('[data-pr="sheet"]').length, close[0] === "a hash with no Scenario" ? 1 : 0, `${close[0]}: nothing opened after the packet`);
    assert.equal(m.docked.filter((label) => label.startsWith("Scenario")).length, 0, `${close[0]}: no Scenario ever took the dock`);
    if (close[0] === "a hash with no Scenario") assert.equal(m.$('[data-pr="field-median"]').inert, false, "the held Turn was let go");
  }
});

test("closing a Scenario sheet that is held for another pick cancels that pick too", async () => {
  const gates = { "scenarios/gas-spike-2022.json": gate() };
  const m = await boot({ gates, scenario: "warmup-2019" });
  assert.equal(m.title(), "Warm-up 2019");
  await m.pick("gas-spike-2022");
  assert.equal(m.$('[data-pr="field-median"]').inert, true);
  m.$('[data-pr="close"]').click();
  gates["scenarios/gas-spike-2022.json"].release();
  await settle();
  assert.equal(m.all('[data-pr="sheet"]').length, 0);
  assert.equal(m.rt.scenarioHash(), null);
});

test("a Scenario in the dock hides the Print pills on the map, and the Turn brings them back", async () => {
  const earlier = { "2026-12-07T05:00:00.000Z": "2026-11-23T05:00:00.000Z", "2026-12-08T15:00:00.000Z": "2026-11-24T15:00:00.000Z" };
  const files = JSON.parse(Object.entries(earlier).reduce((text, [from, to]) => text.replaceAll(from, to), JSON.stringify(weekFiles())));
  const served = {
    "turns/2026-W48/packet.json": files.packet,
    [`turns/2026-W48/dump-${lockName(Date.parse(files.packet.lock_at))}.json`]: files.dump,
    "turns/2026-W48/scores.json": files.scores,
    "turns/2026-W48/changes.json": files.changes,
    "league.json": files.league,
  };
  const custom = (path) => {
    const body = served[path.replace(/^data\/game\//, "")];
    return body ? () => ({ ok: true, status: 200, json: async () => body }) : null;
  };
  const m = await boot({ custom });
  m.rt.applyHash("1");
  await settle();
  const [pills] = m.overlays;
  assert.ok(pills, "the landed Prints put a pill overlay on the map");
  assert.equal(pills.hidden, false, "the Turn in the dock leaves the pills showing");
  await m.pick("warmup-2019");
  assert.equal(m.title(), "Warm-up 2019");
  assert.equal(pills.hidden, true, "a Scenario's Prints are not this map's");
  m.chip.press();
  assert.equal(m.title(), "Turn 2026-W49");
  assert.equal(pills.hidden, false);
});

test("the Turn chip, or a way back to the Turn, while a packet loads wins over the Scenario", async () => {
  const gates = { "scenarios/warmup-2019.json": gate() };
  const m = await boot({ gates });
  m.rt.applyHash(null);
  m.rt.applyScenario("warmup-2019"); // a link followed with no sheet open: nothing to hold
  assert.equal(m.rt.scenarioHash(), "warmup-2019");
  m.chip.press(); // the visitor asks for the Turn
  assert.equal(m.title(), "Turn 2026-W49");
  gates["scenarios/warmup-2019.json"].release();
  await settle();
  assert.equal(m.title(), "Turn 2026-W49", "the Turn stays");
  assert.equal(m.rt.scenarioHash(), null);
});

test("a second pick replaces the first while it loads, and only the second opens", async () => {
  const gates = { "scenarios/gas-spike-2022.json": gate(), "scenarios/payroll-crash-2020.json": gate() };
  const m = await boot({ gates });
  m.rt.applyHash("1");
  await m.pick("gas-spike-2022");
  m.$('[data-pr="scenario-open"][data-id="payroll-crash-2020"]').click();
  assert.equal(m.rt.scenarioHash(), "payroll-crash-2020");
  gates["scenarios/payroll-crash-2020.json"].release();
  await settle();
  assert.equal(m.title(), "Payroll crash 2020");
  gates["scenarios/gas-spike-2022.json"].release();
  await settle();
  assert.equal(m.title(), "Payroll crash 2020", "the slower first packet does not replace the second");
  assert.equal(m.all('[data-pr="sheet"]').length, 1);
});

test("a link to a Scenario that is not there lands on the open Turn, as a first visit does", async () => {
  console.warn = () => {};
  const m = await boot({ scenario: "no-such-scenario" });
  assert.equal(m.title(), "Turn 2026-W49", "the dead link opened the Turn sheet");
  assert.equal(m.all('[data-pr="sheet"]').length, 1);
  assert.equal(m.rt.scenarioHash(), null);
  assert.ok(m.requested.includes("data/game/scenarios/no-such-scenario.json"));
});

test("a Scenario link opens the Scenario alone: the Turn's sheet never shows first", async () => {
  const m = await boot({ scenario: "warmup-2019" });
  assert.equal(m.title(), "Warm-up 2019");
  assert.deepEqual(m.docked, ["Scenario Warm-up 2019"], "only the Scenario ever took the dock");
  assert.equal(m.rt.scenarioHash(), "warmup-2019");
  assert.equal(m.rt.hashValue(), null, "and the hash has no turn= key");
});

test("a played Scenario writes only its own record: no live Drafts key, no coach, and its Drafts are never stored", async () => {
  const m = await boot({ scenario: "warmup-2019" });
  const q = WARM.questions;
  typeIn(m, String(q[0].print.value));
  m.$('[data-pr="next"]').click();
  m.$('[data-pr="skip"]').click();
  m.$('[data-pr="skip"]').click();
  m.$('[data-pr="skip"]').click();
  assert.deepEqual(m.storage.written, [], "Drafts and skips left nothing on the device");
  m.$('[data-pr="reveal"]').click();
  assert.deepEqual(m.storage.written.map((w) => w.split("=")[0]), ["predict:scenario:warmup-2019"], "Reveal wrote the record and nothing else");
  assert.equal(m.storage.getItem(DRAFTS_KEY), null);
  assert.equal(m.storage.getItem("predict:coach"), null);
  assert.equal(m.all('[data-pr="result"]').length, 4);

  const again = await boot({ scenario: "warmup-2019", storage: m.storage });
  assert.equal(again.$('[data-pr="field-median"]').value, "", "a fresh page starts blank");
  assert.deepEqual(again.all('[data-pr="dot"]').map((d) => d.dataset.state), ["none", "none", "none", "none"]);
});

test("the Turn and a Scenario never share the dock: a pick replaces the Turn, and the way back replaces the Scenario", async () => {
  const m = await boot({});
  m.rt.applyHash("1");
  typeIn(m, "3.5");
  await m.pick("warmup-2019");
  assert.equal(m.title(), "Warm-up 2019");
  assert.equal(m.all('[data-pr="sheet"]').length, 1);
  m.$('[data-pr="scenarios-toggle"]').click();
  m.$('[data-pr="turn-open"]').click();
  assert.equal(m.title(), "Turn 2026-W49");
  assert.equal(m.all('[data-pr="sheet"]').length, 1);
  assert.equal(liveDraft(m), 3.5, "the Draft typed before the pick is still there");
  assert.equal(m.rt.scenarioHash(), null);
});

test("the Turn chip in the top bar stays with a Scenario in the dock, counting down the Turn, and the Scenario sheet has none of its own", async () => {
  const m = await boot({ scenario: "warmup-2019" });
  assert.equal(m.title(), "Warm-up 2019");
  assert.ok(m.chip.button, "the chip is mounted");
  assert.equal(m.chip.button.querySelector(".lbl").textContent, "Turn 2026-W49 · locks in 1d 17h · 0 saved");
  assert.equal(m.chip.button.getAttribute("data-state"), "open");
  assert.equal(m.chip.button.getAttribute("aria-pressed"), "false", "the Turn is not the sheet in the dock");
  assert.equal(m.$('[data-pr="chip"]'), null);
  assert.doesNotMatch(m.$('[data-pr="sheet"]').textContent, /locks in|Locks/);
  m.chip.press();
  assert.equal(m.title(), "Turn 2026-W49", "and pressing it opens the Turn in place of the Scenario");
});

const FORECAST = (question, median, version) => ({ question, low: median - 0.1, median, high: median + 0.1, version, receipt: `r${version}00` });
const chipTexts = (m) => ({
  full: m.chip.button.querySelector(".lbl").textContent,
  short: m.chip.button.querySelector(".pr-short").textContent,
  name: m.chip.button.getAttribute("aria-label"),
});

const barFacts = (m) => {
  const el = m.$('[data-pr="bar"]');
  const said = el.querySelector(".pr-bar-msg").textContent;
  const count = (re) => Number(re.exec(said)?.[1] ?? 0);
  return { state: el.dataset.state, drafts: count(/(\d+) drafts?\b/), saved: count(/(\d+) saved\b/) };
};

test("the Turn chip and the save bar count Drafts and saved Forecasts the same way: a saved Forecast stays saved under a Draft, and Save turns Drafts into saved", async () => {
  const saved = [FORECAST("EIA-CA/2027-01-25", 3.1, 1), FORECAST("EIA-FL/2027-01-25", 3.2, 1)];
  const custom = (path) => {
    if (path === "/api/forecasts?turn=2026-W49") return () => ({ ok: true, status: 200, json: async () => ({ forecasts: saved }) });
    if (path.startsWith("/api/forecasts/")) return () => ({ ok: true, status: 200, json: async () => ({ version: 2, receipt: "ab12cd" }) });
    return SIGNED_IN[path] ?? null;
  };
  const m = await boot({ custom });
  const turn = "Turn 2026-W49 · locks in 1d 17h · ";
  assert.deepEqual(chipTexts(m), { full: `${turn}2 saved`, short: "2 saved", name: `${turn}2 saved` }, "two saved, no Drafts, and the total is gone");

  m.rt.applyHash("1");
  assert.deepEqual(barFacts(m), { state: "done", drafts: 0, saved: 2 });
  typeIn(m, "3.5");
  assert.equal(chipTexts(m).full, `${turn}1 draft · 2 saved`, "a Draft over a saved Forecast is a Draft, and the Forecast stays saved");
  assert.deepEqual(barFacts(m), { state: "todo", drafts: 1, saved: 2 }, "the bar counts the same two numbers");
  m.rt.applyHash("3");
  typeIn(m, "3.6");
  assert.deepEqual(chipTexts(m), { full: `${turn}2 drafts · 2 saved`, short: "2 drafts · 2 saved", name: `${turn}2 drafts · 2 saved` });
  assert.deepEqual(barFacts(m), { state: "todo", drafts: 2, saved: 2 });

  m.rt.applyHash("review");
  m.$('[data-pr="save"]').click();
  await settle();
  assert.equal(chipTexts(m).full, `${turn}3 saved`, "once saved, no Drafts are left and all three are saved");
  assert.deepEqual(barFacts(m), { state: "done", drafts: 0, saved: 3 });
});

// --- a link whose files do not load -----------------------------------------------------------------------------

const SIGNED_IN = {
  "/api/session": () => ({ ok: true, status: 200, json: async () => ({ player: { id: "p1", kind: "human", display_name: "Ada" } }) }),
  "/api/forecasts?turn=2026-W49": () => ({ ok: true, status: 200, json: async () => ({ forecasts: [] }) }),
};

for (const [what, failure] of [
  ["a network error", () => { throw new TypeError("Failed to fetch"); }],
  ["a 500", () => ({ ok: false, status: 500, json: async () => null })],
]) {
  test(`a link to a Release week whose files fail to load with ${what} lands on the open Turn and keeps the session`, async () => {
    console.warn = () => {};
    const custom = (path) => SIGNED_IN[path] ?? (path.startsWith("data/game/turns/2026-W48/") ? failure : null);
    const m = await boot({ path: "/r/p1/2026-W48", landing: true, custom });
    assert.equal(m.title(), "Turn 2026-W49", "the sheet opened on the open Turn");
    assert.match(m.$('[data-pr="sheet"]').textContent, /Ada/, "and the session was read");
    assert.deepEqual(m.replaced.at(-1), [null, "", "/"], "the address went back to the map's own");
  });
}

// --- an account that does not answer ----------------------------------------------------------------------------------

const refusedWith = (status, error) => () => ({ ok: false, status, json: async () => ({ error }) });

test("a session read that fails reads as an outage, not as signed out: the Draft stays and Try again signs the visitor in with no reload", async () => {
  let session = refusedWith(500, "internal");
  const custom = (path) => (path === "/api/session" ? () => session() : SIGNED_IN[path] ?? null);
  const m = await boot({ landing: true, custom });
  const sheet = () => m.$('[data-pr="sheet"]').textContent;
  assert.doesNotMatch(sheet(), /Not signed in/);
  assert.match(sheet(), /Could not check your account/);
  assert.match(sheet(), /The server failed/);
  assert.equal(m.$('[data-pr="signin"]'), null, "no way to sign in is offered to a visitor who may be signed in already");
  typeIn(m, "3.5");
  assert.equal(liveDraft(m), 3.5);

  session = SIGNED_IN["/api/session"];
  m.$('[data-pr="account-retry"]').click();
  await settle();
  assert.match(sheet(), /Signed in as Ada/);
  assert.equal(m.$('[data-pr="account-retry"]'), null);
  assert.equal(liveDraft(m), 3.5, "the Draft is where it was");
  assert.equal(m.requested.filter((p) => p === "/api/session").length, 2, "the second read was a new request");
});

test("a host with no Worker still reads as signed out, because a missing session path is not an outage", async () => {
  const m = await boot({ landing: true, custom: (path) => (path === "/api/session" ? () => ({ ok: false, status: 404, json: async () => { throw new SyntaxError("not json"); } }) : null) });
  assert.match(m.$('[data-pr="sheet"]').textContent, /Not signed in/);
  assert.equal(m.$('[data-pr="account-retry"]'), null);
});

test("saved Forecasts that do not load are an outage too, not an empty Turn", async () => {
  let forecasts = refusedWith(503, "internal");
  const custom = (path) => (path === "/api/forecasts?turn=2026-W49" ? () => forecasts() : SIGNED_IN[path] ?? null);
  const m = await boot({ landing: true, custom });
  assert.match(m.$('[data-pr="sheet"]').textContent, /Could not check your account/);
  assert.doesNotMatch(m.$('[data-pr="sheet"]').textContent, /Signed in as Ada/, "the visitor is not shown as signed in with nothing saved");

  forecasts = () => ({ ok: true, status: 200, json: async () => ({ forecasts: [FORECAST(LIVE_Q1, 3.1, 1)] }) });
  m.$('[data-pr="account-retry"]').click();
  await settle();
  assert.match(m.$('[data-pr="sheet"]').textContent, /Signed in as Ada/);
  assert.equal(chipTexts(m).short, "1 saved");
});
