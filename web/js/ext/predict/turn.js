// The open Turn on the map: the Turn chip, the sheet, the Drafts and the account. index.js loads this module after the
// "extensions" event, so none of this is on the boot path.
import { createApi } from "./api.js";
import { createChip } from "./chip.js";
import { createCoach } from "./coach.js";
import { createData } from "./data.js";
import { createDrafts, memoryStorage } from "./drafts.js";
import { createLenses } from "./lenses.js";
import { createPlace } from "./place.js";
import { createPills } from "./pills.js";
import { createRelease } from "./release.js";
import { createRemind } from "./remind.js";
import { createSharedWeek, leaveRoute, parseRoute, planRoute } from "./routes.js";
import { createScenarioDrafts, createScenarios } from "./scenarios.js";
import { createShare } from "./share.js";
import { createSheet, questionCounts, screenFromHash, screenToHash } from "./sheet.js";
import { createWeekData } from "./week.js";

const RECHECK_MS = 5 * 60_000;

function loadStyles() {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL("./predict.css", import.meta.url).href;
  const ready = new Promise((resolve) => {
    link.onload = resolve;
    link.onerror = resolve;
  });
  document.head.appendChild(link);
  return ready;
}

/** localStorage, or an in-memory stand-in when the browser refuses it. */
function deviceStorage() {
  try {
    const s = globalThis.localStorage;
    s.getItem("predict:probe");
    return s;
  } catch {
    return memoryStorage();
  }
}

/**
 * `pending` is what the URL asked for before this module was here: {want, landing, scenario, signin, path}. `want` is the Turn
 * view the URL names, `landing` says the visitor came with no link to another view, `scenario` is the Scenario it names,
 * `signin` is what a return from GitHub brought: {error, joinsAt, signupName}, and `path` is the page's path, which may be a
 * /t/ or /r/ link (routes.js). This module reads them once the Turn has loaded, and clears them.
 */
export function createTurnRuntime(app, pending) {
  let turn = null; // {model, drafts, sheet, place}
  const styles = loadStyles();
  const storage = deviceStorage();
  const data = createData();
  const api = createApi();
  const coach = createCoach({ storage });
  const remind = createRemind({ storage });
  const share = createShare({ onToast: (text) => app.ui.toast?.(text) });
  const scenarios = createScenarios({ data, storage });
  let play = null; // {id, sheet, place}: the Scenario in the dock
  let wanted = null; // the Scenario whose packet is loading
  let held = null; // the sheet that was in the dock when it was picked: it takes no input until the packet arrives
  let button = null;
  let shared = null; // the Release week a path link pinned to the sheet: createSharedWeek's controller
  let routed = null; // the screen a path link opened, while the address bar still names it
  let short = null;
  let recheck = 0;

  const chip = createChip({
    render(text, state, shortText, locked) {
      if (button) {
        button.querySelector(".lbl").textContent = text;
        short.textContent = shortText;
        button.setAttribute("aria-label", text);
        button.setAttribute("data-state", state);
        button.title = state === "week" ? "Open Release week" : "Open this week's Turn";
      }
      turn?.sheet.tick();
      if (locked) {
        release.retarget();
        watchForNextTurn();
      }
    },
  });

  const weekData = createWeekData();
  const pills = createPills(app);
  const lenses = createLenses(app, { data: weekData });
  const release = createRelease({ app, chip, data: weekData, sinks: [pills, lenses] });

  /** The Turn sheet's pressed chip, and the Print pills: a Scenario's Prints are not this map's, so its sheet hides them. */
  function paintPressed() {
    button?.setAttribute("aria-pressed", String(!!turn?.sheet.isOpen));
    button?.classList.toggle("active", !!turn?.sheet.isOpen);
    pills.suppress(!!play?.sheet.isOpen);
  }

  /** The visitor's Drafts and saved Forecasts, counted by the same function the save bar uses. */
  const counts = () => (turn ? questionCounts(turn.model, turn.drafts, turn.sheet.saved) : { drafts: 0, saved: 0 });

  /** The chip goes in once the Turn has loaded, so the bar never shows a button that has nothing to open. */
  function mountChip() {
    if (button) return;
    button = app.ui.addTopButton({
      id: "pr-chip",
      icon: "🎯",
      label: "Turn",
      title: "Open this week's Turn",
      onClick: () => {
        if (turn.sheet.isOpen) {
          cancelPick();
          turn.sheet.close();
        } else openTurn(chip.state === "week" ? { kind: "week" } : undefined, { focus: true });
      },
    });
    if (!button) return;
    short = document.createElement("span");
    short.className = "pr-short";
    short.style.display = "none"; // predict.css shows it, with !important, on a bar too narrow for the whole text
    short.setAttribute("aria-hidden", "true");
    button.appendChild(short);
    button.setAttribute("aria-pressed", "false");
  }

  /** The Turn takes the dock. A Scenario in it goes, and so does a Scenario still loading. */
  function openTurn(screen, opts) {
    cancelPick();
    closePlay();
    turn.sheet.open(screen, opts);
  }

  function closePlay() {
    play?.sheet.close();
    play = null;
  }

  /** The visitor asked for something else, or closed the dock, while a Scenario was loading: it does not open. */
  function cancelPick() {
    wanted = null;
    held?.setBusy(null);
    held = null;
  }

  /** The sheet in the dock now, if any. */
  const inDock = () => (play?.sheet.isOpen ? play.sheet : turn?.sheet.isOpen ? turn.sheet : null);

  /** The ✕ of either sheet: the visitor closed the dock, so a Scenario still loading is no longer wanted. */
  function closedByVisitor() {
    cancelPick();
    button?.focus();
  }

  function applyHash(value) {
    if (!turn) {
      pending.want = value;
      return;
    }
    if (value == null || value === "") {
      cancelPick();
      turn.sheet.close();
      return;
    }
    openTurn(screenFromHash(value, turn.model.questions.length) ?? { kind: "q", i: 0 });
  }

  /**
   * Open a Scenario in the dock, blank, in place of the Turn. Its Drafts are never stored. Until its packet arrives the
   * sheet that was in the dock stays, and takes no input, so nothing typed in it is lost when it goes. Closing the dock
   * meanwhile, or opening the Turn, cancels the pick. A packet that does not load leaves the dock as it was.
   */
  async function openScenario(id, { focus = false } = {}) {
    held?.setBusy(null);
    wanted = id;
    held = inDock();
    held?.setBusy("Loading the Scenario…");
    try {
      const [loaded] = await Promise.all([scenarios.load(id), styles]);
      if (wanted !== id) return; // the visitor asked for something else while it loaded
      cancelPick();
      closePlay();
      turn?.sheet.close();
      const place = createPlace(app, loaded.model.questions);
      const sheet = createSheet({
        app, model: loaded.model, drafts: createScenarioDrafts(loaded), place, coach, api, scenario: loaded, scenarios, share,
        onScenario: (next) => openScenario(next, { focus: true }),
        onTurn: turn ? () => openTurn(undefined, { focus: true }) : null,
        returnFocus: closedByVisitor,
        onScreen() {
          paintPressed();
          app.hash.soon();
        },
      });
      play = { id, sheet, place };
      sheet.open({ kind: "q", i: 0 }, { focus });
    } catch (err) {
      const current = wanted === id;
      if (current) cancelPick();
      console.warn("predict: the Scenario did not load", err);
      if (current && turn && !turn.sheet.isOpen && !play?.sheet.isOpen) turn.sheet.open(); // a dead link lands as the first visit does
      app.hash.soon();
    }
  }

  function applyScenario(value) {
    pending.scenario = null;
    if (value == null || value === "") {
      cancelPick();
      closePlay();
    } else if (!(play?.id === value && play.sheet.isOpen)) openScenario(value);
  }

  /** The address bar goes back to the map's own once the visitor leaves the view a path link named. */
  function settleRoute(sheet) {
    if (!routed || (sheet.isOpen && screenToHash(sheet.screen) === routed)) return;
    routed = null;
    leaveRoute();
  }

  /**
   * Open the view a path link names (routes.js planRoute) on the Turn's sheet. The open Turn before its Lock opens its
   * Question; a locked Turn's Release week opens as the one the sheet follows when it is that Turn and for the visitor, and
   * as a pinned week otherwise. Resolves false when there is nothing to show, and the visitor lands as if there were no link.
   */
  async function followRoute(plan) {
    const { sheet, model } = turn;
    if (plan.view === "turn") {
      const i = plan.index ?? 0;
      routed = screenToHash({ kind: "q", i });
      sheet.open({ kind: "q", i }, { entry: plan.index !== null });
      return true;
    }
    if (plan.player === null && release.week?.turn === plan.turn) {
      routed = "week";
      sheet.open({ kind: "week" });
      if (plan.question) sheet.revealCard(plan.question, { expand: true });
      return true;
    }
    const held = createSharedWeek({
      data: weekData, sheet, makePlace: (questions) => createPlace(app, questions), stateName: release.stateName, playTurn: model.turn,
    });
    shared = held;
    if (!(await held.show(plan))) {
      if (shared === held) shared = null;
      return false;
    }
    if (shared !== held) return true; // the visitor left before it opened
    routed = "week";
    sheet.open({ kind: "week" });
    return true;
  }

  async function start(turnId, previous = null) {
    const [model] = await Promise.all([data.turn(turnId), styles]);
    mountChip();
    const wasOpen = turn?.sheet.isOpen;
    turn?.sheet.close();
    const drafts = createDrafts({ storage, turn: model.turn, lockAt: model.lockAt, now: () => Date.now() });
    const place = createPlace(app, model.questions);
    const { want, landing, signin, path } = pending;
    pending.want = null;
    pending.landing = false;
    pending.signin = null;
    pending.path = null;
    routed = null;
    shared?.stop();
    shared = null;
    const route = parseRoute(path);
    const plan = route
      ? planRoute(route, { open: model.turn, lockAt: model.lockAt, now: Date.now(), questionIds: model.questions.map((x) => x.id) })
      : null;
    // A deep link overrides the landing rule. A hash that names another view (#turn=3, #city=) keeps its own; #turn=week keeps a week link's.
    const follow = plan && plan.view !== "none" && ((want === null && landing) || (want === "week" && plan.view === "week")) ? plan : null;
    const sheet = createSheet({
      app, model, drafts, place, coach, api, scenarios, share, remind, onScenario: (id) => openScenario(id, { focus: true }), now: () => Date.now(),
      signupName: signin?.signupName ?? "",
      onRetrySession: () => loadAccount(turn),
      onSession() {
        chip.setCounts(counts());
        release.refreshSession();
        shared?.refreshSession();
      },
      returnFocus: closedByVisitor,
      onUnpin() {
        shared?.stop();
        shared = null;
      },
      onScreen() {
        paintPressed();
        app.hash.soon();
        settleRoute(sheet);
      },
    });
    turn = { model, drafts, place, sheet };
    drafts.subscribe(() => chip.setCounts(counts()));
    chip.set({ turn: model.turn, lockAt: model.lockAt, ...counts() });
    const weekReady = release.follow(turn, previous).catch((err) => console.warn("predict: Release week did not load", err));
    if ((want === "week" || follow?.view === "week") && !signin?.error) await weekReady;
    if (signin?.error) sheet.open({ kind: "refusal", reason: signin.error, joinsAt: signin.joinsAt });
    else if (follow && (await followRoute(follow))) {
      // the link's view is open
    } else if (want) applyHash(want);
    else if (landing || wasOpen) sheet.open({ kind: "q", i: 0 });
    if (route && !routed) leaveRoute();
    loadAccount(turn);
  }

  /**
   * The session and saved Forecasts arrive after the sheet is up. A host with no Worker reads as signed out. A request
   * that failed does not: the sheet says it could not check, keeps the Drafts and offers to ask again.
   */
  async function loadAccount(t) {
    const session = await api.session();
    const forecasts = session.ok && session.session.player ? await api.forecasts(t.model.turn) : { ok: true, forecasts: [] };
    if (turn !== t) return;
    const failed = [session, forecasts].find((r) => !r.ok);
    if (failed) t.sheet.setSessionError(failed.error);
    else t.sheet.setSession(session.session, forecasts.forecasts);
  }

  /** After a Lock, look for the next Turn's packet now and every few minutes, while the page is open. */
  function watchForNextTurn() {
    if (recheck) return;
    const look = async () => {
      recheck = 0;
      try {
        const current = await data.current();
        if (current && current.open !== turn?.model.turn) {
          await start(current.open, current.previous);
          return;
        }
      } catch (err) {
        console.warn("predict: could not look for the next Turn", err);
      }
      recheck = setTimeout(look, RECHECK_MS);
    };
    recheck = setTimeout(look, 0);
  }

  return {
    /** Read current.json and open the Turn it names, if there is one, then the Scenario the URL names. */
    async run() {
      try {
        const current = await data.current();
        if (current) await start(current.open, current.previous);
      } catch (err) {
        console.warn("predict: the Turn did not load", err);
      } finally {
        pending.want = null;
        pending.landing = false;
        pending.signin = null;
        pending.path = null;
      }
      const id = pending.scenario;
      pending.scenario = null;
      if (id) await openScenario(id);
    },
    applyHash,
    applyScenario,
    /** The hash value for the scenario key: the open Scenario, or the one the URL asked for while it loads. */
    scenarioHash: () => (play?.sheet.isOpen ? play.id : wanted ?? pending.scenario ?? null),
    /** The hash value for the Turn key: the open screen, or what the URL asked for while the Turn is still loading. */
    hashValue: () => (turn ? (turn.sheet.isOpen ? screenToHash(turn.sheet.screen) : null) : pending.want),
    /** A click on one of the Turn's places jumps the sheet to its Question; one on the place already shown falls through. */
    mapClick(ev) {
      const shown = play?.sheet.isOpen ? play : turn?.sheet.isOpen ? turn : null;
      if (!shown || app.mode) return false;
      if (shown === turn && turn.sheet.screen.kind === "week") {
        const hit = shared ? shared.questionAt(ev) : release.questionAt(ev);
        if (!hit) return false;
        turn.sheet.revealCard(hit.id);
        return true;
      }
      const x = shown.place.questionAt(ev);
      const screen = shown.sheet.screen;
      if (!x || (screen.kind === "q" && screen.i === x.index)) return false;
      shown.sheet.showQuestion(x);
      return true;
    },
    lostDock() {
      turn?.sheet.lostDock();
      play?.sheet.lostDock();
    },
  };
}
