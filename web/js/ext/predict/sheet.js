// The Turn sheet: a guided pass through the open Turn in the right dock, one Question per screen, then Review.
// Hooks for tests and lanes are the data-pr attributes: sheet, dot, question, chart, slot, naive, spread, field-low,
// field-median, field-high, back, skip, next, review, row, signin, rules, strip, coach. A Scenario adds scenarios-toggle,
// scenario-panel, scenario-open, brief, reveal, results, result, points, spread-points, happened, replay, turn-open.
import { esc } from "../../format.js";
import { countdown } from "./chip.js";
import { stripText } from "./coach.js";
import { createChart } from "./chart.js";
import { etLabel, formatValue, periodLabel } from "./data.js";
import { createFields } from "./fields.js";
import { renderRules } from "./rules.js";
import { SCENARIO_LABEL, listHtml, resultsHtml } from "./scenarios.js";

const WIDTH = 520;
const BACK_TARGET = "#turn=review";

const NO_SESSION = { player: null, signedIn: false, hasSavedForecast: false };

/** Ids of the Turn's Questions that hold a Draft or a saved Forecast. */
export function answeredIds(model, drafts, saved) {
  const held = new Set([...drafts.ids(), ...saved.keys()]);
  return new Set(model.questions.filter((q) => held.has(q.id)).map((q) => q.id));
}

/** "median 3.720 (3.581 to 3.854)" for a Draft or a saved Forecast. */
function rangeText(f, decimals) {
  const fmt = (v) => formatValue(v, decimals);
  const open = f.low != null && f.high != null && (f.low !== f.median || f.high !== f.median);
  return `median ${fmt(f.median)}${open ? ` (${fmt(f.low ?? f.median)} to ${fmt(f.high ?? f.median)})` : ""}`;
}

/** The account line under the Lock line. After the Lock the Drafts are gone, so it stops saying they are kept. */
export function accountLine(session, isLocked) {
  if (session.player) return `Signed in as ${session.player.name}`;
  return isLocked ? "Not signed in" : "Not signed in · drafts kept on this device";
}

const STATE_WORDS = { draft: "Draft", skip: "Skipped", saved: "Saved", none: "Not answered" };

/** A progress dot's accessible name: the Question and what the visitor holds on it. */
export const dotLabel = (i, placeName, state) => `Question ${i + 1}, ${placeName}: ${STATE_WORDS[state]}`;

/** The value text of a Review row, plain: the Draft, else Skip, else the saved Forecast, else the Naive fallback. */
export function reviewValue({ draft, skipped, saved, decimals }) {
  if (draft) return rangeText(draft, decimals);
  if (skipped) return "Skipped → Naive";
  if (saved) return `Saved ${rangeText(saved, decimals)} · v${saved.version} · receipt ${String(saved.receipt).slice(0, 4)}…`;
  return "Not answered → Naive";
}

/** One Review row. Every value in it, the saved Forecast's included, goes through esc. */
export function reviewRowHtml(x, i, state, value) {
  return `<li><button type="button" class="pr-row" data-pr="row" data-i="${i}" data-state="${state}">
        <span class="n">${i + 1}</span><span class="t">${esc(x.label)}<small>${esc(x.placeName)}, ${esc(periodLabel(x.period))}</small></span>
        <span class="v">${esc(value)}</span></button></li>`;
}

/** Hash value for a screen, and back. */
export const screenToHash = (s) => (s.kind === "q" ? String(s.i + 1) : s.kind === "review" || s.kind === "rules" ? s.kind : null);
export function screenFromHash(v, total) {
  if (v === "review" || v === "rules") return { kind: v };
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= total ? { kind: "q", i: n - 1 } : null;
}

/**
 * The sheet of one Turn, or of one Scenario when `scenario` is the play from scenarios.js. A Scenario has no Lock, no
 * countdown and no account: its Review ends in Reveal, which settles it on the spot and shows every result card. The
 * Scenario list comes from `scenarios`, and a pick or a way back to the live Turn goes out through `onScenario(id)` and
 * `onTurn()` (null when there is no live Turn).
 */
export function createSheet({ app, model, drafts, place, coach, api, scenario = null, scenarios, onScenario, onTurn, now = Date.now, onScreen, returnFocus }) {
  const total = model.questions.length;
  const label = scenario ? `Scenario ${scenario.title}` : `Turn ${model.turn}`;
  const st = { screen: { kind: "q", i: 0 }, session: NO_SESSION, saved: new Map(), open: false, rulesFrom: null, result: null, record: null, index: null, listOpen: false };
  let root = null;
  let body = null;
  let chart = null;
  let fields = null;
  let markEl = null;
  let dockEl = null;

  const q = (i) => model.questions[i];
  const locked = () => !scenario && now() >= model.lockAt;
  const draftState = (id) => (drafts.get(id) ? "draft" : drafts.isSkipped(id) ? "skip" : st.saved.has(id) ? "saved" : "none");

  function buildRoot() {
    root = document.createElement("div");
    root.className = "pr-sheet";
    root.dataset.pr = "sheet";
    root.tabIndex = -1;
    root.setAttribute("aria-label", label);
    root.innerHTML = `<header class="pr-head">
        <div class="pr-title"><b data-pr="turn">${esc(scenario ? scenario.title : `Turn ${model.turn}`)}</b>
          <button type="button" class="pr-scenbtn" data-pr="scenarios-toggle" aria-expanded="false" hidden>Scenarios ▾</button>
          <button type="button" class="pr-icon" data-pr="rules-open" aria-label="Rules" title="Rules">?</button>
          <button type="button" class="pr-icon" data-pr="close" aria-label="Close the ${scenario ? "Scenario" : "Turn sheet"}" title="Close">✕</button></div>
        <div class="pr-lock" data-pr="lock"></div>
        <div class="pr-acct" data-pr="account"></div>
        <div class="pr-scenlist" data-pr="scenario-panel" hidden></div>
        <div class="pr-dots" role="group" aria-label="Questions">${model.questions
          .map((x, i) => `<button type="button" class="pr-dot" data-pr="dot" data-i="${i}" aria-label="Question ${i + 1}, ${esc(x.placeName)}"></button>`)
          .join("")}<button type="button" class="pr-dot pr-dot-review" data-pr="dot-review" aria-label="Review">✓</button></div>
      </header><div class="pr-body" data-pr="body"></div>`;
    body = root.querySelector(".pr-body");
    root.addEventListener("click", onClick);
    root.addEventListener("keydown", onKey);
    st.listOpen = false;
    mountList();
  }

  function updateHeader() {
    if (!root) return;
    const t = now();
    root.dataset.phase = st.screen.kind === "results" ? "revealed" : "play";
    root.querySelector('[data-pr="lock"]').textContent = scenario
      ? `As it stood at the Lock, ${etLabel(model.lockAt, { year: true })}`
      : locked()
        ? `Locked ${etLabel(model.lockAt)}`
        : `Locks ${etLabel(model.lockAt)} · in ${countdown(model.lockAt - t)}`;
    const { session } = st;
    root.querySelector('[data-pr="account"]').textContent = scenario ? SCENARIO_LABEL : accountLine(session, locked());
    root.querySelectorAll('[data-pr="dot"]').forEach((dot) => {
      const i = Number(dot.dataset.i);
      dot.dataset.state = draftState(q(i).id);
      dot.setAttribute("aria-label", dotLabel(i, q(i).placeName, dot.dataset.state));
      if (st.screen.kind === "q" && st.screen.i === i) dot.setAttribute("aria-current", "step");
      else dot.removeAttribute("aria-current");
    });
    const rd = root.querySelector('[data-pr="dot-review"]');
    if (st.screen.kind === "review") rd.setAttribute("aria-current", "step");
    else rd.removeAttribute("aria-current");
  }

  function clearBody() {
    chart?.destroy();
    chart = null;
    fields = null;
    markEl = null;
    body.replaceChildren();
  }

  function stripHtml() {
    return `<div class="pr-strip" data-pr="strip"><p>${esc(stripText(total))} <a href="#turn=rules" data-pr="strip-rules">Rules ›</a></p></div>`;
  }

  /** The Warm-up link joins the strip once the Scenario index is known to exist. */
  function addWarmup() {
    const strip = body.querySelector('[data-pr="strip"]');
    if (!strip) return;
    scenarios.index().then((index) => {
      if (!index?.some((s) => s.id === "warmup-2019") || !strip.isConnected || strip.querySelector('[data-pr="warmup"]')) return;
      strip.insertAdjacentHTML("beforeend", `<a class="pr-warm" data-pr="warmup" href="#scenario=warmup-2019">New to this? Warm-up 2019, 4 Questions, results instantly</a>`);
    });
  }

  function renderQuestion(i) {
    const x = q(i);
    const adj = x.series.adjustment === "NSA" ? "not seasonally adjusted" : "seasonally adjusted";
    body.innerHTML = `${i === 0 ? introHtml() : ""}
      <h2 class="pr-q" data-pr="question" tabindex="-1">${esc(x.title)}, ${esc(periodLabel(x.period))}?</h2>
      <p class="pr-sub">First Release ${esc(etLabel(x.release.at, { year: !!scenario }))} · ${esc(x.series.unit)}, ${adj}, ${esc(x.series.cadence)}</p>
      ${x.notes.map((n) => `<p class="pr-note" data-pr="note-${n.kind}">${esc(n.text)}</p>`).join("")}
      <div class="pr-chartwrap" data-pr="chartwrap"></div>
      <p class="pr-legend"><span class="pr-key pr-key-naive"></span>Naive <b>${formatValue(x.naive.value, x.series.decimals)}</b>
        <span class="pr-key pr-key-spread"></span>Spread <b>${formatValue(x.spread.low, x.series.decimals)} to ${formatValue(x.spread.high, x.series.decimals)}</b></p>
      <div class="pr-fieldswrap"></div>
      <p class="pr-skipped" data-pr="skipped" hidden>Skipped. This Question counts as Naive. Click the chart to forecast it instead.</p>
      <p class="pr-saved" data-pr="saved" hidden></p>
      <nav class="pr-nav">
        <button type="button" class="pr-btn" data-pr="back"${i === 0 ? " disabled" : ""}>← Back</button>
        <button type="button" class="pr-btn" data-pr="skip">Skip</button>
        <button type="button" class="pr-btn pr-primary" data-pr="next">${i === total - 1 ? "Review →" : "Next →"}</button>
      </nav>`;
    const draft = drafts.get(x.id);
    chart = createChart({ host: body.querySelector(".pr-chartwrap"), q: x, draft, onDraft: (d) => store(x, d, "chart") });
    fields = createFields({ host: body.querySelector(".pr-fieldswrap"), q: x, read: () => drafts.get(x.id), onChange: (d) => store(x, d, "fields") });
    syncStatus();
    renderMark();
    addWarmup();
  }

  /** Keep the Draft. `source` is where the edit came from: that view already shows it, the other follows. */
  function store(x, d, source) {
    if (d === null) drafts.clear(x.id);
    else if (!drafts.set(x.id, d)) return;
    else coach.noteDraft();
    if (source !== "chart") chart?.update(d);
    if (source !== "fields") fields?.refresh();
    syncStatus();
    renderMark();
  }

  /** The parts of a Question screen that follow the Draft: skip notice, saved line, strip, dots. */
  function syncStatus() {
    updateHeader();
    if (!root || st.screen.kind !== "q") return;
    const x = q(st.screen.i);
    const skipped = body.querySelector('[data-pr="skipped"]');
    if (skipped) skipped.hidden = !drafts.isSkipped(x.id) || !!drafts.get(x.id);
    const saved = body.querySelector('[data-pr="saved"]');
    const f = st.saved.get(x.id);
    if (saved) {
      saved.hidden = !f;
      if (f) saved.textContent = `Saved: ${rangeText(f, x.series.decimals)} · v${f.version} · receipt ${String(f.receipt).slice(0, 4)}…`;
    }
    if (!coach.stripVisible()) body.querySelector('[data-pr="strip"]')?.remove();
  }

  /** The coach mark to show on Question 1, one at a time. */
  function renderMark() {
    markEl?.remove();
    markEl = null;
    if (st.screen.kind !== "q" || st.screen.i !== 0) return;
    const mark = coach.nextMark();
    if (!mark) return;
    markEl = document.createElement("div");
    markEl.className = `pr-coach pr-coach-${mark.anchor}`;
    markEl.dataset.pr = "coach";
    markEl.dataset.mark = mark.id;
    markEl.setAttribute("role", "note");
    markEl.innerHTML = `<span>${esc(mark.text)}</span><button type="button" data-pr="coach-dismiss" aria-label="Dismiss this tip">×</button>`;
    if (mark.anchor === "skip") body.querySelector(".pr-nav").prepend(markEl);
    else body.querySelector(".pr-chartwrap").prepend(markEl);
  }

  function renderReview() {
    const rows = model.questions.map((x, i) => {
      const value = reviewValue({ draft: drafts.get(x.id), skipped: drafts.isSkipped(x.id), saved: st.saved.get(x.id), decimals: x.series.decimals });
      return reviewRowHtml(x, i, draftState(x.id), value);
    });
    const nDraft = model.questions.filter((x) => drafts.get(x.id)).length;
    const nSkip = model.questions.filter((x) => drafts.isSkipped(x.id)).length;
    const target = location.pathname + location.search + BACK_TARGET;
    body.innerHTML = `<section class="pr-review" data-pr="review">
        <h2 class="pr-q" tabindex="-1">Review</h2>
        <p class="pr-sub">${nDraft} Draft${nDraft === 1 ? "" : "s"} · ${nSkip} skipped. Anything not answered counts as Naive.</p>
        <ol class="pr-rows">${rows.join("")}</ol>
        ${scenario
          ? `<p class="pr-sub">${esc(SCENARIO_LABEL)}. Reveal settles it on the first Prints. Nothing is saved or sent anywhere.</p>`
          : st.session.player ? "" : `<a class="pr-btn pr-primary pr-signin" data-pr="signin" href="${esc(api.signInUrl(target))}">Sign in with GitHub to save</a>
        <p class="pr-sub">Drafts stay on this device until you save. A saved Forecast goes public under your name at Lock.</p>`}
        <nav class="pr-nav"><button type="button" class="pr-btn" data-pr="back">← Back</button>${scenario ? `<button type="button" class="pr-btn pr-primary" data-pr="reveal">Reveal</button>` : ""}</nav>
      </section>`;
  }

  function renderLocked() {
    body.innerHTML = `<section class="pr-locked" data-pr="locked">
        <h2 class="pr-q" tabindex="-1">Turn ${esc(model.turn)} is locked</h2>
        <p class="pr-sub">It locked ${esc(etLabel(model.lockAt))}. Forecasts on it are closed, and a Draft that was not saved is gone.</p>
        <ol class="pr-rows">${model.questions.map((x, i) => `<li class="pr-row" data-state="none"><span class="n">${i + 1}</span><span class="t">${esc(x.label)}<small>${esc(x.placeName)}, ${esc(periodLabel(x.period))}</small></span></li>`).join("")}</ol>
      </section>`;
  }

  function renderResults() {
    body.innerHTML = resultsHtml({ title: scenario.title, result: st.result, record: st.record, hasTurn: !!onTurn });
  }

  /** Once revealed only the results (and Rules) show, and results need a Reveal first. */
  const scenarioScreen = (next) => {
    if (st.result) return next.kind === "rules" ? next : { kind: "results" };
    return next.kind === "results" ? { kind: "review" } : next;
  };

  function reveal() {
    st.result = scenario.settle((id) => drafts.get(id));
    st.record = scenarios.results.record(scenario.id, st.result.total);
    go({ kind: "results" }, { focus: true });
    paintList();
  }

  /** A replay starts blank. */
  function replay() {
    for (const x of model.questions) drafts.clear(x.id);
    st.result = null;
    st.record = null;
    go({ kind: "q", i: 0 }, { focus: true });
  }

  function paintList() {
    const panel = root?.querySelector('[data-pr="scenario-panel"]');
    if (!panel || !st.index) return;
    panel.hidden = !st.listOpen;
    root.querySelector('[data-pr="scenarios-toggle"]').setAttribute("aria-expanded", String(st.listOpen));
    if (!st.listOpen) return;
    const back = scenario && onTurn ? `<button type="button" class="pr-btn pr-turnback" data-pr="turn-open">← This week's Turn</button>` : "";
    panel.innerHTML = back + listHtml(st.index, scenarios.results, scenario?.id);
  }

  /** The Scenarios button joins the header once the index is known to exist. */
  function mountList() {
    const mine = root;
    scenarios.index().then((index) => {
      if (!index?.length || root !== mine) return;
      st.index = index;
      mine.querySelector('[data-pr="scenarios-toggle"]').hidden = false;
      paintList();
    });
  }

  /** The strip above Question 1: a Turn's first-visit help, or a Scenario's brief. */
  function introHtml() {
    if (scenario) return `<div class="pr-strip" data-pr="brief"><p>${esc(scenario.brief)}</p></div>`;
    return coach.stripVisible() ? stripHtml() : "";
  }

  /** Show a screen. `focus` moves keyboard focus into the sheet, which user actions do and landing does not. */
  function go(next, { focus = false } = {}) {
    if (!root) return;
    if (scenario) next = scenarioScreen(next);
    if (st.screen.kind === "q" && st.screen.i === 0 && markEl) coach.dismiss(markEl.dataset.mark);
    if (next.kind === "rules" && st.screen.kind !== "rules") st.rulesFrom = st.screen;
    st.screen = locked() ? { kind: "locked" } : next;
    clearBody();
    const s = st.screen;
    if (s.kind === "q") renderQuestion(s.i);
    else if (s.kind === "review") renderReview();
    else if (s.kind === "rules") renderRules(body, { onBack: () => go(st.rulesFrom ?? { kind: "q", i: 0 }, { focus: true }) });
    else if (s.kind === "results") renderResults();
    else renderLocked();
    if (s.kind === "q") place.frame(q(s.i));
    updateHeader();
    if (focus) (body.querySelector(".pr-q") ?? root).focus({ preventScroll: true });
    body.scrollTop = 0;
    root.scrollTop = 0;
    onScreen?.();
  }

  const step = (d) => {
    const s = st.screen;
    if (s.kind !== "q") return;
    const i = s.i + d;
    if (i >= 0 && i < total) go({ kind: "q", i }, { focus: true });
  };

  function onClick(e) {
    const t = e.target.closest("[data-pr]");
    if (!t) return;
    const s = st.screen;
    switch (t.dataset.pr) {
      case "close": close(); return returnFocus?.();
      case "rules-open": return go({ kind: "rules" }, { focus: true });
      case "strip-rules": e.preventDefault(); return go({ kind: "rules" }, { focus: true });
      case "dot": return go({ kind: "q", i: Number(t.dataset.i) }, { focus: true });
      case "dot-review": return go({ kind: "review" }, { focus: true });
      case "row": return go({ kind: "q", i: Number(t.dataset.i) }, { focus: true });
      case "coach-dismiss": coach.dismiss(markEl.dataset.mark); return renderMark();
      case "back":
        return s.kind === "review" ? go({ kind: "q", i: total - 1 }, { focus: true }) : step(-1);
      case "skip":
        if (s.kind !== "q") return;
        drafts.skip(q(s.i).id);
        coach.dismiss("skip");
        return s.i === total - 1 ? go({ kind: "review" }, { focus: true }) : step(1);
      case "next":
        return s.i === total - 1 ? go({ kind: "review" }, { focus: true }) : step(1);
      case "reveal": return reveal();
      case "replay": return replay();
      case "scenarios-toggle":
        st.listOpen = !st.listOpen;
        return paintList();
      case "scenario-open": return onScenario?.(t.dataset.id);
      case "turn-open": return onTurn?.();
      case "warmup":
        e.preventDefault();
        return onScenario?.("warmup-2019");
    }
  }

  /** Left and right move between Questions. The sheet takes them, with focus inside it, so the map does not pan. */
  function onKey(e) {
    if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const t = e.target;
    if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable) return;
    e.preventDefault();
    step(e.key === "ArrowRight" ? 1 : -1);
  }

  function open(next, { focus = false } = {}) {
    if (app.mode === "city") app.setMode(null); // the City View uses the same dock
    dockEl = app.ui.dock("right", { width: WIDTH, label });
    dockEl.classList.add("pr-dock");
    dockEl.replaceChildren();
    buildRoot();
    dockEl.appendChild(root);
    st.open = true;
    place.show();
    go(next ?? st.screen, { focus });
    if (focus) root.focus({ preventScroll: true });
  }

  function close() {
    if (!st.open) return;
    st.open = false;
    chart?.destroy();
    chart = null;
    if (dockEl?.contains(root)) {
      dockEl.classList.remove("pr-dock");
      app.ui.undock("right");
    }
    root = null;
    place.hide();
    onScreen?.();
  }

  /** Another view took the dock (the City View): the sheet is closed without touching the dock. */
  function lostDock() {
    if (!st.open || root?.isConnected) return;
    st.open = false;
    chart = null;
    root = null;
    dockEl?.classList.remove("pr-dock");
    place.hide();
    onScreen?.();
  }

  return {
    open,
    close,
    lostDock,
    go,
    get isOpen() { return st.open; },
    get screen() { return st.screen; },
    /** Jump to a Question, as a map click on its place does. */
    showQuestion(x) {
      if (st.open && st.screen.kind === "results") {
        root.querySelector(`[data-pr="result"][data-i="${x.index}"]`)?.scrollIntoView({ block: "nearest" });
      } else if (st.open) go({ kind: "q", i: x.index }, { focus: false });
      else open({ kind: "q", i: x.index });
    },
    setSession(session, forecasts) {
      st.session = session;
      st.saved = new Map(forecasts.map((f) => [f.question, f]));
      if (st.open && st.screen.kind === "review") go(st.screen);
      else syncStatus();
    },
    /** The clock moved: the countdown, and the lock itself. */
    tick() {
      if (!st.open || scenario) return;
      if (locked() && st.screen.kind !== "locked") go({ kind: "locked" });
      else updateHeader();
    },
  };
}
