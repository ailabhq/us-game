// The Turn sheet: a guided pass through the open Turn in the right dock, one Question per screen, then Review.
// Hooks for tests and lanes are the data-pr attributes: sheet, dot, question, chart, slot, naive, spread, field-low,
// field-median, field-high, back, skip, withdraw, withdraw-error, next, review, row, signin, save, signup, refusal,
// account, account-signin, account-name, account-retry, bar, save-error, retry,
// agents, delete, rules, strip, coach, views, view-turn, view-week, player-title. Release week (timeline.js) adds week.
// A Scenario adds scenarios-toggle, scenario-panel, scenario-open, brief, reveal, results, result, points, spread-points,
// happened, replay, turn-open, share-scenario. The Share popover (share.js) and the reminder offer (remind.js) add
// share-pop, share-copy, share-download, share-native, remind, remind-dismiss.
//
// This file is the shell: the header, the dock, the visitor's session and the way from one screen to the next. Each screen is
// its own module and the shell dispatches to it by `screen.kind` through one interface:
//   mount(body, screen, prev)  draw into `body`; `prev` is the screen the visitor came from
//   leave(next)                optional: the screen is about to go, or to be drawn again; `next` is where it goes
//   sync()                     optional: a Draft, a saved Forecast or the session changed; bring the live parts up to date
//   settled(screen)            optional: the screen is on view and scrolled to the top
//   hooks                      optional: {data-pr: (target, event) => void} for the clicks on its own elements
//   arrow(d)                   optional: Left (-1) and Right (1) were pressed
//   bar, survivesLock          optional flags: the save bar shows on it; it stays when the Turn has locked
// What differs between the live Turn and a Scenario is data in `mode` (turn-mode.js, scenario.js), which the screens read.
import { esc } from "../../format.js";
import { questionCounts } from "./chip.js";
import { accountHtml, accountLine, accountStage, NO_SESSION } from "./account-line.js";
import { createAccountScreens } from "./account-screens.js";
import { menuChoice, signInHref } from "./account.js";
import { createLocked, createRefusal } from "./notice.js";
import { createQuestion } from "./question.js";
import { createReview } from "./review.js";
import { createRules } from "./rules.js";
import { createSaveBar } from "./save-bar.js";
import { createScenario, scenarioMode } from "./scenario.js";
import { turnMode } from "./turn-mode.js";
import { createWeek } from "./week-screen.js";

const WIDTH = 520;

const STATE_WORDS = { draft: "Draft", skip: "Skipped", saved: "Saved", none: "Not answered" };

/** A progress dot's accessible name: the Question and what the visitor holds on it. */
export const dotLabel = (i, placeName, state) => `Question ${i + 1}, ${placeName}: ${STATE_WORDS[state]}`;

/** Hash value for a screen, and back. */
export const screenToHash = (s) => (s.kind === "q" ? String(s.i + 1) : s.kind === "review" || s.kind === "rules" || s.kind === "week" ? s.kind : null);
export function screenFromHash(v, total) {
  if (v === "review" || v === "rules" || v === "week") return { kind: v };
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= total ? { kind: "q", i: n - 1 } : null;
}

/**
 * The sheet of one Turn, or of one Scenario when `scenario` is the play from scenarios.js. A Scenario has no Lock, no
 * countdown and no account: its Review ends in Reveal, which settles it on the spot and shows every result card. The
 * Scenario list comes from `scenarios`, and a pick or a way back to the live Turn goes out through `onScenario(id)` and
 * `onTurn()` (null when there is no live Turn).
 * `signupName` is the GitHub profile name the sign-in brought, for the sign-up form. `onSession()` runs after the
 * session or the saved Forecasts changed, so the chip can recount.
 */
export function createSheet({
  app, model, drafts, place, coach: liveCoach, api, scenario = null, scenarios, onScenario, onTurn, signupName = "",
  now = Date.now, onScreen, onSession, onRetrySession, returnFocus, share = null, remind = null, onUnpin,
}) {
  const mode = scenario ? scenarioMode(scenario, model) : turnMode({ model, coach: liveCoach, remind });
  const st = { screen: { kind: "q", i: 0 }, open: false, busy: null };
  /** Who is at the sheet and what the Worker says they hold: the session, their saved Forecasts by Question id, the Drafts a save refused (Question id to error code), and whether the session has answered yet. */
  const visitor = { session: NO_SESSION, saved: new Map(), refused: new Map(), known: false };
  let root = null;
  let accountMarkup = null;
  let body = null;
  let dockEl = null;

  const locked = () => now() >= mode.lockAt;
  const draftState = (id) => (drafts.get(id) ? "draft" : visitor.saved.has(id) ? "saved" : drafts.isSkipped(id) ? "skip" : "none");
  const counts = () => questionCounts(model, drafts, visitor.saved);

  /** What every screen is given: the Turn, the visitor, and the few ways back into the sheet. */
  const env = {
    model, drafts, api, scenarios, share, place, mode, visitor, onScenario, onTurn,
    go, sync, redraw, setSession, setSessionError, locked, counts, draftState,
    refresh: updateHeader,
    changed: () => onSession?.(),
    isOpen: () => st.open,
    screen: () => st.screen,
    busy: () => st.busy,
    stage: () => accountStage(visitor.session, { locked: locked(), scenario: mode.practice }),
    get root() { return root; },
    get body() { return body; },
    get dock() { return dockEl; },
  };

  const week = createWeek(env, { onUnpin });
  const play = createScenario(env, scenario);
  const review = createReview(env);
  const saveBar = createSaveBar(env, { beforeSave: review.dismissOffer });
  const question = createQuestion(env);
  const screens = {
    q: question,
    review,
    rules: createRules(env),
    results: play.results,
    week: week.screen,
    ...createAccountScreens(env, { signupName }),
    refusal: createRefusal(env),
    locked: createLocked(env),
  };

  function buildRoot() {
    root = document.createElement("div");
    accountMarkup = null;
    saveBar.reset();
    root.className = "pr-sheet";
    root.dataset.pr = "sheet";
    root.tabIndex = -1;
    root.setAttribute("aria-label", mode.label);
    root.innerHTML = `<header class="pr-head">
        <div class="pr-title"><b data-pr="turn">${esc(mode.title)}</b>
          <button type="button" class="pr-scenbtn" data-pr="scenarios-toggle" aria-expanded="false" hidden>Scenarios ▾</button>
          <button type="button" class="pr-icon" data-pr="rules-open" aria-label="Rules" title="Rules">?</button>
          ${mode.chrome.accountButton}
          <button type="button" class="pr-icon" data-pr="close" aria-label="${mode.closeLabel}" title="Close">✕</button></div>
        ${mode.chrome.accountMenu}
        ${mode.chrome.views}
        <div class="pr-lock" data-pr="lock"></div>
        <div class="pr-acct" data-pr="account"></div>
        <div class="pr-ptitle" data-pr="player-title" hidden></div>
        <div class="pr-busy" data-pr="busy" role="status" hidden></div>
        <div class="pr-scenlist" data-pr="scenario-panel" hidden></div>
        <div class="pr-dots" role="group" aria-label="Questions">${model.questions
          .map((x, i) => `<button type="button" class="pr-dot" data-pr="dot" data-i="${i}" aria-label="Question ${i + 1}, ${esc(x.placeName)}"></button>`)
          .join("")}<button type="button" class="pr-dot pr-dot-review" data-pr="dot-review" aria-label="Review">✓</button></div>
      </header><div class="pr-body" data-pr="body"></div>${mode.chrome.bar}`;
    body = root.querySelector(".pr-body");
    root.addEventListener("click", onClick);
    root.addEventListener("keydown", onKey);
    play.mountList(root);
  }

  function setMenu(open) {
    const menu = root?.querySelector('[data-pr="account-menu"]');
    if (!menu) return;
    menu.hidden = !open;
    root.querySelector('[data-pr="account-open"]').setAttribute("aria-expanded", String(open));
  }

  function updateHeader() {
    if (!root) return;
    const wk = week.shown();
    const onWeek = st.screen.kind === "week" && !!wk;
    root.dataset.phase = st.screen.kind === "results" ? "revealed" : "play";
    root.querySelector('[data-pr="lock"]').textContent = mode.lockLine({ week: onWeek ? wk : null, locked: locked(), t: now() });
    const { session } = visitor;
    const line = accountLine(session, { locked: locked(), scenario: mode.practice, naming: st.screen.kind === "signup" });
    const acct = root.querySelector('[data-pr="account"]');
    const html = accountHtml(line, line.action?.kind === "link" ? signInHref(api) : "");
    if (accountMarkup !== html) {
      accountMarkup = html;
      acct.innerHTML = html;
    }
    const accountOpen = root.querySelector('[data-pr="account-open"]');
    if (accountOpen) accountOpen.hidden = !session.player;
    if (!session.player) setMenu(false);
    const title = root.querySelector('[data-pr="player-title"]');
    const held = session.player && wk?.self !== false ? wk?.me?.title ?? null : null;
    title.hidden = !held;
    title.textContent = held ? `Title \u00b7 ${held}` : "";
    const views = root.querySelector('[data-pr="views"]');
    if (views) {
      views.hidden = !wk || locked();
      views.querySelector('[data-pr="view-turn"]').setAttribute("aria-pressed", String(!onWeek));
      views.querySelector('[data-pr="view-week"]').setAttribute("aria-pressed", String(onWeek));
    }
    root.querySelector(".pr-dots").hidden = onWeek;
    const busy = root.querySelector('[data-pr="busy"]');
    busy.hidden = !st.busy;
    busy.textContent = st.busy ?? "";
    if (st.busy) body.setAttribute("inert", "");
    else body.removeAttribute("inert");
    root.querySelectorAll('[data-pr="dot"]').forEach((dot) => {
      const i = Number(dot.dataset.i);
      dot.dataset.state = draftState(model.questions[i].id);
      dot.setAttribute("aria-label", dotLabel(i, model.questions[i].placeName, dot.dataset.state));
      if (st.screen.kind === "q" && st.screen.i === i) dot.setAttribute("aria-current", "step");
      else dot.removeAttribute("aria-current");
    });
    const rd = root.querySelector('[data-pr="dot-review"]');
    if (st.screen.kind === "review") rd.setAttribute("aria-current", "step");
    else rd.removeAttribute("aria-current");
    saveBar.paint(!!screens[st.screen.kind].bar);
  }

  /** The header, and the live parts of the screen on view. */
  function sync() {
    updateHeader();
    if (root) screens[st.screen.kind].sync?.();
  }

  /** Something changed behind the screen, such as a save or a withdraw that came back: Review draws its rows again, any other screen follows. */
  function redraw() {
    if (st.open && st.screen.kind === "review") go(st.screen);
    else sync();
  }

  /** The screen that really shows: Release week needs its files, and a Turn that has locked has no Question to answer. */
  function landing(next) {
    const wanted = next.kind === "week" && !week.shown() ? { kind: "q", i: 0 } : next;
    if (!locked() || screens[wanted.kind].survivesLock) return wanted;
    return { kind: week.shown() ? "week" : "locked" };
  }

  /** Show a screen. `focus` moves keyboard focus into the sheet, which user actions do and landing does not. */
  function go(next, { focus = false } = {}) {
    if (!root) return;
    const prev = st.screen;
    const target = landing(play.route(next));
    screens[prev.kind].leave?.(target);
    st.screen = target;
    if (target.kind !== "week") week.release();
    share?.close(false);
    body.replaceChildren();
    setMenu(false);
    screens[target.kind].mount(body, target, prev);
    week.showPlaces(target.kind);
    updateHeader();
    if (focus) (body.querySelector(".pr-q") ?? root).focus({ preventScroll: true });
    body.scrollTop = 0;
    root.scrollTop = 0;
    screens[target.kind].settled?.(target);
    onScreen?.();
  }

  const toQuestion = (t) => go({ kind: "q", i: Number(t.dataset.i) }, { focus: true });
  const toSignup = () => go({ kind: "signup" }, { focus: true });
  const toAccount = (t) => go({ kind: menuChoice(t.dataset.pr) }, { focus: true });

  /** The clicks that mean the same on every screen: the header, the dots, the bar and the rows. The screen on view answers its own. */
  const hooks = {
    close: () => {
      close();
      returnFocus?.();
    },
    "view-turn": () => go({ kind: "q", i: 0 }, { focus: true }),
    "view-week": () => go({ kind: "week" }, { focus: true }),
    "rules-open": () => go({ kind: "rules" }, { focus: true }),
    "account-open": () => setMenu(root.querySelector('[data-pr="account-menu"]').hidden),
    "menu-agents": toAccount,
    "menu-delete": toAccount,
    "finish-signup": toSignup,
    "account-name": toSignup,
    "account-retry": retrySession,
    retry: retrySession,
    save: () => void saveBar.save(),
    dot: toQuestion,
    "dot-review": () => go({ kind: "review" }, { focus: true }),
    row: toQuestion,
    ...play.hooks,
  };

  /** A click anywhere on the page but the menu and its button closes the menu, the map and the top bar included. */
  function onDocumentClick(e) {
    if (!e.target.closest?.('[data-pr="account-menu"], [data-pr="account-open"]')) setMenu(false);
  }

  function onClick(e) {
    const t = e.target.closest("[data-pr]");
    if (!t) return;
    (hooks[t.dataset.pr] ?? screens[st.screen.kind].hooks?.[t.dataset.pr])?.(t, e);
  }

  /** Left and right move between Questions. The sheet takes them, with focus inside it, so the map does not pan. */
  function onKey(e) {
    if (e.key === "Escape" && root.querySelector('[data-pr="account-menu"]')?.hidden === false) {
      e.preventDefault();
      setMenu(false);
      root.querySelector('[data-pr="account-open"]').focus();
      return;
    }
    if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const t = e.target;
    if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable) return;
    e.preventDefault();
    screens[st.screen.kind].arrow?.(e.key === "ArrowRight" ? 1 : -1);
  }

  function open(next, { focus = false, entry = false } = {}) {
    if (app.mode === "city") app.setMode(null); // the City View uses the same dock
    dockEl = app.ui.dock("right", { width: WIDTH, label: mode.label });
    dockEl.classList.add("pr-dock");
    dockEl.replaceChildren();
    buildRoot();
    dockEl.appendChild(root);
    st.open = true;
    document.addEventListener("click", onDocumentClick, true);
    question.enter(entry && next?.kind === "q" ? next.i : null);
    go(next ?? st.screen, { focus });
    if (focus) root.focus({ preventScroll: true });
  }

  function close() {
    if (!st.open) return;
    st.open = false;
    week.release();
    share?.close(false);
    question.close();
    document.removeEventListener("click", onDocumentClick, true);
    if (dockEl?.contains(root)) {
      dockEl.classList.remove("pr-dock");
      app.ui.undock("right");
    }
    root = null;
    place.hide();
    week.hidePlace();
    onScreen?.();
  }

  /** Another view took the dock (the City View): the sheet is closed without touching the dock. */
  function lostDock() {
    if (!st.open || root?.isConnected) return;
    st.open = false;
    week.release();
    share?.close(false);
    question.close();
    document.removeEventListener("click", onDocumentClick, true);
    root = null;
    dockEl?.classList.remove("pr-dock");
    place.hide();
    week.hidePlace();
    onScreen?.();
  }

  /**
   * The session or the saved Forecasts could not be read. That is not signed out: the account line and the bar say so, the
   * Drafts stay, and the visitor can ask again. A session the Worker says has ended is signed out, as a refused save treats it.
   */
  function setSessionError(error) {
    setSession(error === "no_session" ? NO_SESSION : { ...NO_SESSION, error }, []);
  }

  function retrySession() {
    if (!onRetrySession || !visitor.session.error || visitor.session.retrying) return;
    visitor.session = { ...visitor.session, retrying: true };
    updateHeader();
    onRetrySession();
  }

  /** The session and the visitor's saved Forecasts have arrived, or changed. */
  function setSession(session, forecasts) {
    const first = !visitor.known || !!visitor.session.error; // the first answer that is not an error
    visitor.session = session;
    visitor.saved = new Map(forecasts.map((f) => [f.question, f]));
    onSession?.(); // may pin the week again for this visitor: while the session is unknown that redraws the loading screen
    visitor.known = true;
    if (!st.open) return;
    // The first answer is the visitor back from GitHub, on whatever screen the return link named: the name form opens there.
    // A later answer opens it only from Review, so it never pulls a visitor off a Question they chose to read.
    const nameless = session.signedIn && !session.player && !locked();
    if (nameless && (first || st.screen.kind === "review")) go({ kind: "signup" });
    else if (st.screen.kind === "review") go(st.screen);
    else if (first && st.screen.kind === "week") go(st.screen, { focus: !!root?.contains(root.ownerDocument?.activeElement) });
    else sync();
  }

  return {
    open,
    close,
    lostDock,
    go,
    setSession,
    setSessionError,
    /** Release week arrived or changed: the week.js model, or null when the Turn has none. See week-screen.js for these and `pinWeek`. */
    setWeek: week.set,
    revealCard: week.reveal,
    pinWeek: week.pin,
    get week() { return week.own; },
    /** The session the sheet holds: {player, signedIn, hasSavedForecast}, plus `error` when it could not be read. */
    get session() { return visitor.session; },
    get isOpen() { return st.open; },
    get screen() { return st.screen; },
    /**
     * Hold the sheet while a Scenario's packet loads: `text` shows under the header and the body takes no input, so a
     * fill typed meanwhile is not lost when the Scenario replaces it. `null` lets go.
     */
    setBusy(text) {
      st.busy = text;
      updateHeader();
    },
    /** The visitor's saved Forecasts by Question id. */
    get saved() { return visitor.saved; },
    /** Jump to a Question, as a map click on its place does. */
    showQuestion(x) {
      const here = st.open && screens[st.screen.kind].showQuestion;
      if (here) here(x);
      else if (st.open) go({ kind: "q", i: x.index }, { focus: false });
      else open({ kind: "q", i: x.index });
    },
    /** The clock moved: the countdown, and the lock itself. */
    tick() {
      if (!st.open) return;
      if (locked() && st.screen.kind !== "locked" && !screens[st.screen.kind].survivesLock) go({ kind: "locked" });
      else updateHeader();
    },
  };
}
