// The open Turn on the map: the Turn chip, the sheet, the Drafts and the account. index.js loads this module after the
// "extensions" event, so none of this is on the boot path.
import { createApi } from "./api.js";
import { createChip } from "./chip.js";
import { createCoach } from "./coach.js";
import { createData } from "./data.js";
import { createDrafts } from "./drafts.js";
import { createLenses } from "./lenses.js";
import { createPlace } from "./place.js";
import { createPills } from "./pills.js";
import { createRelease } from "./release.js";
import { answeredIds, createSheet, screenFromHash, screenToHash } from "./sheet.js";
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
    const map = new Map();
    return {
      get length() { return map.size; },
      key: (i) => [...map.keys()][i] ?? null,
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, String(v)),
      removeItem: (k) => void map.delete(k),
    };
  }
}

/**
 * `pending` is what the URL asked for before this module was here: {want, landing, signin}. `want` is the Turn view the
 * URL names, `landing` says the visitor came with no link to another view, and `signin` is what a return from GitHub
 * brought: {error, joinsAt, signupName}. This module reads all three once the Turn has loaded, and clears them.
 */
export function createTurnRuntime(app, pending) {
  let turn = null; // {model, drafts, sheet, place}
  const styles = loadStyles();
  const storage = deviceStorage();
  const data = createData();
  const api = createApi();
  const coach = createCoach({ storage });
  let button = null;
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

  function paintPressed() {
    button?.setAttribute("aria-pressed", String(!!turn?.sheet.isOpen));
    button?.classList.toggle("active", !!turn?.sheet.isOpen);
  }

  /** The visitor's Drafts and saved Forecasts, one count per Question. */
  const count = () => (turn ? answeredIds(turn.model, turn.drafts, turn.sheet.saved).size : 0);

  /** The chip goes in once the Turn has loaded, so the bar never shows a button that has nothing to open. */
  function mountChip() {
    if (button) return;
    button = app.ui.addTopButton({
      id: "pr-chip",
      icon: "🎯",
      label: "Turn",
      title: "Open this week's Turn",
      onClick: () => {
        if (turn.sheet.isOpen) turn.sheet.close();
        else turn.sheet.open(chip.state === "week" ? { kind: "week" } : undefined, { focus: true });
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

  function applyHash(value) {
    if (!turn) {
      pending.want = value;
      return;
    }
    if (value == null || value === "") {
      turn.sheet.close();
      return;
    }
    turn.sheet.open(screenFromHash(value, turn.model.questions.length) ?? { kind: "q", i: 0 });
  }

  async function start(turnId, previous = null) {
    const [model] = await Promise.all([data.turn(turnId), styles]);
    mountChip();
    const wasOpen = turn?.sheet.isOpen;
    turn?.sheet.close();
    const drafts = createDrafts({ storage, turn: model.turn, lockAt: model.lockAt, now: () => Date.now() });
    const place = createPlace(app, model.questions);
    const { want, landing, signin } = pending;
    pending.want = null;
    pending.landing = false;
    pending.signin = null;
    const sheet = createSheet({
      app, model, drafts, place, coach, api, scenarios: data.hasScenarios, now: () => Date.now(),
      signupName: signin?.signupName ?? "",
      onSession() {
        chip.setCount(count());
        release.refreshSession();
      },
      returnFocus: () => button?.focus(),
      onScreen() {
        paintPressed();
        app.hash.soon();
      },
    });
    turn = { model, drafts, place, sheet };
    drafts.subscribe(() => chip.setCount(count()));
    chip.set({ turn: model.turn, lockAt: model.lockAt, count: count(), total: model.questions.length });
    const weekReady = release.follow(turn, previous).catch((err) => console.warn("predict: Release week did not load", err));
    if (want === "week" && !signin?.error) await weekReady;
    if (signin?.error) sheet.open({ kind: "refusal", reason: signin.error, joinsAt: signin.joinsAt });
    else if (want) applyHash(want);
    else if (landing || wasOpen) sheet.open({ kind: "q", i: 0 });
    loadAccount(turn);
  }

  /** The session and saved Forecasts arrive after the sheet is up. A host with no Worker reads as signed out. */
  async function loadAccount(t) {
    const session = await api.session();
    const forecasts = session.player ? await api.forecasts(t.model.turn) : [];
    if (turn !== t) return;
    t.sheet.setSession(session, forecasts);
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
    /** Read current.json and open the Turn it names, if there is one. */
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
      }
    },
    applyHash,
    /** The hash value for the Turn key: the open screen, or what the URL asked for while the Turn is still loading. */
    hashValue: () => (turn ? (turn.sheet.isOpen ? screenToHash(turn.sheet.screen) : null) : pending.want),
    /** A click on one of the Turn's places jumps the sheet to its Question; one on the place already shown falls through. */
    mapClick(ev) {
      if (!turn?.sheet.isOpen || app.mode) return false;
      if (turn.sheet.screen.kind === "week") {
        const hit = release.questionAt(ev);
        if (!hit) return false;
        turn.sheet.revealCard(hit.id);
        return true;
      }
      const x = turn.place.questionAt(ev);
      const shown = turn.sheet.screen;
      if (!x || (shown.kind === "q" && shown.i === x.index)) return false;
      turn.sheet.showQuestion(x);
      return true;
    },
    lostDock: () => turn?.sheet.lostDock(),
  };
}
