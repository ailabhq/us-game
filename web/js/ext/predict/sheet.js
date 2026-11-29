// The Turn sheet: a guided pass through the open Turn in the right dock, one Question per screen, then Review.
// Hooks for tests and lanes are the data-pr attributes: sheet, dot, question, chart, slot, naive, spread, field-low,
// field-median, field-high, back, skip, withdraw, withdraw-error, next, review, row, signin, save, signup, refusal,
// account, account-signin, account-name, account-retry, bar, save-error, retry,
// agents, delete, rules, strip, coach, views, view-turn, view-week, player-title. Release week (timeline.js) adds week.
// A Scenario adds scenarios-toggle, scenario-panel, scenario-open, brief, reveal, results, result, points, spread-points,
// happened, replay, turn-open, share-scenario. The Share popover (share.js) and the reminder offer (remind.js) add
// share-pop, share-copy, share-download, share-native, remind, remind-dismiss.
import { esc } from "../../format.js";
import { memoryStorage } from "../../storage.js";
import { countdown } from "./chip.js";
import { AGENT_LINK, createCoach, stripText } from "./coach.js";
import { createChart } from "./chart.js";
import { etLabel, formatValue, periodLabel, rangeText } from "./data.js";
import { effective } from "./drafts.js";
import { createFields } from "./fields.js";
import { renderRules } from "./rules.js";
import { mountTimeline } from "./timeline.js";
import {
  errorHtml, errorText, menuChoice, menuHtml, refusalHtml, renderAgents, renderDelete, renderSignup, signInHref,
} from "./account.js";
import { MAX_VALUE, SCENARIO_LABEL, listHtml, resultsHtml } from "./scenarios.js";
import { remindOfferHtml } from "./remind.js";
import { resultLink, scenarioLink } from "./share.js";

/** A file name from an id: the Question's `/` and anything else a file system objects to become `-`. */
const fileSlug = (id) => String(id).replace(/[^A-Za-z0-9._-]+/g, "-");

const WIDTH = 520;
const SKIPPED_TEXT = "Skipped. This Question counts as Naive. Click the chart to forecast it instead.";
const WITHDRAWN_TEXT = "Withdrawn. Your saved Forecast is removed and this Question counts as Naive. Click the chart to forecast it again before the Lock.";
const UNSCORABLE_TEXT = "These numbers can't be scored. Go back, change the one that is too large, and Reveal again.";
/** The line under the rows on Review: what a saved Forecast is. The bar holds the one Save. */
const SAVE_NOTE = "Drafts stay on this device until you save. A saved Forecast goes public under your name at Lock. You can edit it and save it again until then.";

const NO_SESSION = { player: null, signedIn: false, hasSavedForecast: false };

/** Screens that stay when the Turn has locked: the ones about the account, not about the Turn's Questions. */
const SURVIVES_LOCK = new Set(["signup", "refusal", "agents", "delete", "week"]);
const ACCOUNT_SCREENS = new Set(["agents", "delete"]);

/**
 * The one place that counts the Turn's Drafts and saved Forecasts, for the chip and the save bar alike. The two are
 * counted apart and a Question can be in both: a saved Forecast stays on the site, and is what scores at the Lock, until a
 * save replaces it, so a Draft over it adds a Draft and leaves the saved count alone.
 */
export function questionCounts(model, drafts, saved) {
  const drafted = new Set(drafts.ids());
  const counts = { drafts: 0, saved: 0 };
  for (const q of model.questions) {
    if (drafted.has(q.id)) counts.drafts++;
    if (saved.has(q.id)) counts.saved++;
  }
  return counts;
}

/**
 * The account line is a function of one stage. Each stage has its text and, when the visitor can do something about it,
 * the action that follows the text: a link out to GitHub, or a button to the name form.
 */
const ACCOUNT_STAGES = {
  out: () => ({ text: "Not signed in", action: { kind: "link", hook: "account-signin", label: "Sign in with GitHub to save" } }),
  nameless: () => ({ text: "Signed in with GitHub", action: { kind: "button", hook: "account-name", label: "Choose your name" } }),
  naming: () => ({ text: "Signed in with GitHub", action: null }),
  player: (session) => ({ text: `Signed in as ${session.player.name}`, action: null }),
  lockedOut: () => ({ text: "Not signed in", action: null }),
  lockedNameless: () => ({ text: "Signed in with GitHub", action: null }),
  scenario: () => ({ text: SCENARIO_LABEL, action: null }),
  unreachable: (session) => (session.retrying
    ? { text: "Checking your account\u2026", action: null }
    : { text: "Could not check your account", action: { kind: "button", hook: "account-retry", label: "Try again" } }),
};

/** The stage of the account line. After the Lock the Drafts are gone, so no stage asks the visitor to sign in to save. A session that could not be read is its own stage: it is not signed out. */
export function accountStage(session, { locked = false, scenario = false, naming = false } = {}) {
  if (scenario) return "scenario";
  if (session.error) return "unreachable";
  if (session.player) return "player";
  if (session.signedIn) return locked ? "lockedNameless" : naming ? "naming" : "nameless";
  return locked ? "lockedOut" : "out";
}

/** The account line under the Lock line: {text, action}, where `action` is null or {kind: "link" | "button", hook, label}. */
export const accountLine = (session, view) => ACCOUNT_STAGES[accountStage(session, view)](session);

/** The account line as markup: its text, then its action after a separator. Every value goes through esc. */
export function accountHtml({ text, action }, href) {
  if (!action) return esc(text);
  const label = esc(action.label);
  const control = action.kind === "link"
    ? `<a class="pr-act" data-pr="${action.hook}" href="${esc(href)}">${label}</a>`
    : `<button type="button" class="pr-act" data-pr="${action.hook}">${label}</button>`;
  return `${esc(text)} \u00b7 ${control}`;
}

const STATE_WORDS = { draft: "Draft", skip: "Skipped", saved: "Saved", none: "Not answered" };

/** A progress dot's accessible name: the Question and what the visitor holds on it. */
export const dotLabel = (i, placeName, state) => `Question ${i + 1}, ${placeName}: ${STATE_WORDS[state]}`;

/**
 * The value text of a Review row, plain: the Draft, else the saved Forecast, else Skip, else the Naive fallback.
 * A saved Forecast outranks a skip marker, because the server scores it at the Lock whatever this device skipped.
 * A Draft says why it is not saved when `error` is the reason a save was refused, and says so when `notSaved`.
 */
export function reviewValue({ draft, skipped, saved, decimals, error, notSaved }) {
  if (draft) {
    const text = rangeText(draft, decimals);
    return error ? `${text} · not saved: ${error}` : notSaved ? `${text} · not saved` : text;
  }
  if (saved) return `Saved ${rangeText(saved, decimals)} · v${saved.version} · receipt ${String(saved.receipt).slice(0, 4)}…`;
  if (skipped) return "Skipped → Naive";
  return "Not answered → Naive";
}

/** One Review row. Every value in it, the saved Forecast's included, goes through esc. */
export function reviewRowHtml(x, i, state, value) {
  return `<li><button type="button" class="pr-row" data-pr="row" data-i="${i}" data-state="${state}">
        <span class="n">${i + 1}</span><span class="t">${esc(x.label)}<small>${esc(x.placeName)}, ${esc(periodLabel(x.period))}</small></span>
        <span class="v">${esc(value)}</span></button></li>`;
}

/** The Save button's text: "Save 3 Forecasts". */
export const saveLabel = (n) => `Save ${n} Forecast${n === 1 ? "" : "s"}`;

const draftsText = (n) => `${n} draft${n === 1 ? "" : "s"}`;
const bold = (text) => ({ bold: text });

/**
 * The save bar at the bottom of the sheet is a function of the account stage and what the visitor holds: one message,
 * and at most one action, whose label names the next step. `message` is plain strings and {bold} spans. `state` is
 * "todo", "error" (a save came back refused, or the account could not be read) or "done" (everything answered is saved).
 * No stage but the three of a visitor who can still save, and the one that could not be read, has a bar, so the name
 * form, a locked Turn and a Scenario show none.
 */
export function saveBar(stage, { nDraft, nSaved, saving = false, failed = 0, error = null, retrying = false }) {
  const unsaved = [bold(draftsText(nDraft)), " on this device \u00b7 not saved yet"];
  if (stage === "unreachable") {
    const kept = nDraft ? [bold(draftsText(nDraft)), " kept on this device \u00b7 "] : [];
    return { state: "error", message: [...kept, errorText(error)], action: { kind: "button", hook: "retry", label: retrying ? "Checking\u2026" : "Try again", disabled: retrying } };
  }
  if (stage === "out") return { state: "todo", message: unsaved, action: { kind: "link", hook: "signin", label: "Sign in with GitHub to save" } };
  if (stage === "nameless") return { state: "todo", message: unsaved, action: { kind: "button", hook: "finish-signup", label: "Choose your name" } };
  if (stage !== "player") return null;
  if (!nDraft) {
    return nSaved
      ? { state: "done", message: [`\u2713 ${nSaved} saved on the site`], action: null }
      : { state: "todo", message: ["Nothing saved yet \u00b7 answer a Question, then save"], action: null };
  }
  const message = failed
    ? [bold(`${failed} Forecast${failed === 1 ? "" : "s"}`), " not saved \u00b7 your Drafts are kept, and Review says why"]
    : nSaved ? [bold(String(nSaved)), " saved \u00b7 ", bold(draftsText(nDraft)), " not saved yet"] : unsaved;
  const action = { kind: "button", hook: "save", label: saving ? "Saving\u2026" : saveLabel(nDraft), disabled: saving };
  return { state: failed ? "error" : "todo", message, action };
}

/** The bar's inside: its message, then its action. Every value goes through esc. */
export function saveBarHtml({ state, message, action }, href) {
  const text = message.map((p) => (typeof p === "string" ? esc(p) : `<b>${esc(p.bold)}</b>`)).join("");
  const msg = `<span class="pr-bar-msg"${state === "error" ? ` role="alert" data-pr="save-error"` : ""}>${text}</span>`;
  if (!action) return msg;
  const label = esc(action.label);
  return action.kind === "link"
    ? `${msg}<a class="pr-btn pr-primary" data-pr="${action.hook}" href="${esc(href)}">${label}</a>`
    : `${msg}<button type="button" class="pr-btn pr-primary" data-pr="${action.hook}"${action.disabled ? " disabled" : ""}>${label}</button>`;
}

/** A saved Forecast as a Draft, for editing it: low and high that sit on the median are left unset. */
export function draftOfSaved(f) {
  return { median: f.median, low: f.low === f.median ? null : f.low, high: f.high === f.median ? null : f.high };
}

const sameDraft = (a, b) => a && b && a.median === b.median && a.low === b.low && a.high === b.high;

/**
 * Save every Draft, one `PUT` each, all at once. A Draft is cleared only after its own save has come back ok, and only
 * if the visitor has not changed it meanwhile. A save that succeeded goes into `saved` before its Draft goes, so the
 * Question never reads as unanswered. Returns {attempted, failed}, where `failed` maps a Question id to its error code.
 */
export async function saveDrafts({ questions, drafts, saved, api }) {
  const sent = questions.map((x) => ({ x, draft: drafts.get(x.id) })).filter((s) => s.draft);
  const results = await Promise.all(sent.map(async (s) => ({ ...s, res: await api.saveForecast(s.x.id, effective(s.draft)) })));
  const failed = new Map();
  for (const { x, draft, res } of results) {
    if (!res.ok) {
      failed.set(x.id, res.error);
      continue;
    }
    saved.set(x.id, { question: x.id, ...effective(draft), version: res.version, receipt: res.receipt });
    if (sameDraft(drafts.get(x.id), draft)) drafts.clear(x.id);
  }
  return { attempted: sent.length, failed };
}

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
  const total = model.questions.length;
  const label = scenario ? `Scenario ${scenario.title}` : `Turn ${model.turn}`;
  // A Scenario's help marks live and die with the sheet. The live Turn's first-visit help (its strip, Warm-up link
  // and marks) is the live Turn's: a Scenario never reads it or writes it.
  const coach = scenario ? createCoach({ storage: memoryStorage() }) : liveCoach;
  const st = {
    screen: { kind: "q", i: 0 }, session: NO_SESSION, saved: new Map(), open: false, rulesFrom: null, accountFrom: null,
    signupName, saving: false, saveErrors: new Map(), withdrawing: null, withdrawErrors: new Map(), withdrawn: new Set(),
    week: null, weekPlace: null, stateName: (s) => s, timeline: null, sessionKnown: false,
    pinned: null, want: null, entry: null, remindOffer: false,
    result: null, record: null, index: null, listOpen: false, busy: null,
  };
  let root = null;
  let accountMarkup = null;
  let barMarkup = null;
  let body = null;
  let chart = null;
  let fields = null;
  let markEl = null;
  let dockEl = null;

  const q = (i) => model.questions[i];
  const locked = () => !scenario && now() >= model.lockAt;
  /** The Release week on screen: a pinned one (a link to another Turn or Player), else the one the Turn follows. */
  const weekOf = () => st.pinned?.week ?? st.week;
  const weekPlaceOf = () => (st.pinned ? st.pinned.weekPlace : st.weekPlace);

  /** The visitor left the pinned Release week (or closed the sheet): its places go from the map and the runtime is told. */
  function unpin() {
    if (!st.pinned) return;
    const { weekPlace } = st.pinned;
    st.pinned = null;
    weekPlace?.hide();
    onUnpin?.();
  }
  const draftState = (id) => (drafts.get(id) ? "draft" : st.saved.has(id) ? "saved" : drafts.isSkipped(id) ? "skip" : "none");
  const counts = () => questionCounts(model, drafts, st.saved);
  const stripOn = () => coach.stripVisible(st.session.hasSavedForecast);

  function buildRoot() {
    root = document.createElement("div");
    accountMarkup = null;
    barMarkup = null;
    root.className = "pr-sheet";
    root.dataset.pr = "sheet";
    root.tabIndex = -1;
    root.setAttribute("aria-label", label);
    root.innerHTML = `<header class="pr-head">
        <div class="pr-title"><b data-pr="turn">${esc(scenario ? scenario.title : `Turn ${model.turn}`)}</b>
          <button type="button" class="pr-scenbtn" data-pr="scenarios-toggle" aria-expanded="false" hidden>Scenarios ▾</button>
          <button type="button" class="pr-icon" data-pr="rules-open" aria-label="Rules" title="Rules">?</button>
          ${scenario ? "" : `<button type="button" class="pr-icon" data-pr="account-open" aria-label="Account menu" aria-haspopup="menu" aria-expanded="false" title="Account" hidden>👤</button>`}
          <button type="button" class="pr-icon" data-pr="close" aria-label="Close the ${scenario ? "Scenario" : "Turn sheet"}" title="Close">✕</button></div>
        ${scenario ? "" : `<div class="pr-menu" role="menu" data-pr="account-menu" hidden>${menuHtml()}</div>`}
        ${scenario ? "" : `<div class="pr-views" role="group" aria-label="View" data-pr="views" hidden>
          <button type="button" class="pr-tab" data-pr="view-turn" aria-pressed="true">Turn ${esc(model.turn)}</button>
          <button type="button" class="pr-tab" data-pr="view-week" aria-pressed="false">Last Turn \u00b7 Release week</button></div>`}
        <div class="pr-lock" data-pr="lock"></div>
        <div class="pr-acct" data-pr="account"></div>
        <div class="pr-ptitle" data-pr="player-title" hidden></div>
        <div class="pr-busy" data-pr="busy" role="status" hidden></div>
        <div class="pr-scenlist" data-pr="scenario-panel" hidden></div>
        <div class="pr-dots" role="group" aria-label="Questions">${model.questions
          .map((x, i) => `<button type="button" class="pr-dot" data-pr="dot" data-i="${i}" aria-label="Question ${i + 1}, ${esc(x.placeName)}"></button>`)
          .join("")}<button type="button" class="pr-dot pr-dot-review" data-pr="dot-review" aria-label="Review">✓</button></div>
      </header><div class="pr-body" data-pr="body"></div>${scenario ? "" : `<div class="pr-bar" data-pr="bar" role="status" hidden></div>`}`;
    body = root.querySelector(".pr-body");
    root.addEventListener("click", onClick);
    root.addEventListener("keydown", onKey);
    st.listOpen = false;
    mountList();
  }

  function setMenu(open) {
    const menu = root?.querySelector('[data-pr="account-menu"]');
    if (!menu) return;
    menu.hidden = !open;
    root.querySelector('[data-pr="account-open"]').setAttribute("aria-expanded", String(open));
  }

  /** The save bar shows on the Question and Review screens of an open Turn, and nowhere else. Its markup is written only when it changed. */
  function updateBar() {
    const bar = root.querySelector('[data-pr="bar"]');
    if (!bar) return;
    const onScreen = st.screen.kind === "q" || st.screen.kind === "review";
    const stage = accountStage(st.session, { locked: locked(), scenario: !!scenario });
    const { drafts: nDraft, saved: nSaved } = counts();
    const spec = onScreen
      ? saveBar(stage, { nDraft, nSaved, saving: st.saving, failed: st.saveErrors.size, error: st.session.error ?? null, retrying: !!st.session.retrying })
      : null;
    const html = spec ? saveBarHtml(spec, signInHref(api)) : "";
    root.classList.toggle("pr-barred", !!spec);
    bar.hidden = !spec;
    if (spec) bar.dataset.state = spec.state;
    if (barMarkup !== html) {
      barMarkup = html;
      bar.innerHTML = html;
    }
    if (st.busy) bar.setAttribute("inert", "");
    else bar.removeAttribute("inert");
  }

  function updateHeader() {
    if (!root) return;
    const t = now();
    const wk = weekOf();
    const onWeek = !scenario && st.screen.kind === "week" && !!wk;
    root.dataset.phase = st.screen.kind === "results" ? "revealed" : "play";
    root.querySelector('[data-pr="lock"]').textContent = scenario
      ? `As it stood at the Lock, ${etLabel(model.lockAt, { year: true })}`
      : onWeek
        ? `Turn ${wk.turn} locked ${etLabel(wk.lockAt)}`
        : locked()
          ? `Locked ${etLabel(model.lockAt)}`
          : `Locks ${etLabel(model.lockAt)} \u00b7 in ${countdown(model.lockAt - t)}`;
    const { session } = st;
    const line = accountLine(session, { locked: locked(), scenario: !!scenario, naming: st.screen.kind === "signup" });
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
    const held = !scenario && session.player && wk?.self !== false ? wk?.me?.title ?? null : null;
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
      dot.dataset.state = draftState(q(i).id);
      dot.setAttribute("aria-label", dotLabel(i, q(i).placeName, dot.dataset.state));
      if (st.screen.kind === "q" && st.screen.i === i) dot.setAttribute("aria-current", "step");
      else dot.removeAttribute("aria-current");
    });
    const rd = root.querySelector('[data-pr="dot-review"]');
    if (st.screen.kind === "review") rd.setAttribute("aria-current", "step");
    else rd.removeAttribute("aria-current");
    updateBar();
  }

  function clearBody() {
    st.timeline?.destroy();
    st.timeline = null;
    chart?.destroy();
    chart = null;
    fields = null;
    markEl = null;
    body.replaceChildren();
  }

  function stripHtml() {
    return `<div class="pr-strip" data-pr="strip"><p>${esc(stripText(total))} <a href="#turn=rules" data-pr="strip-rules">Rules ›</a></p>
      <a class="pr-warm" data-pr="agent-link" href="${esc(AGENT_LINK.href)}" target="_blank" rel="noopener">${esc(AGENT_LINK.text)}</a></div>`;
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
    body.innerHTML = `${i === 0 || i === st.entry ? introHtml() : ""}
      <h2 class="pr-q" data-pr="question" tabindex="-1">${esc(x.title)}, ${esc(periodLabel(x.period))}?</h2>
      <p class="pr-sub">First Release ${esc(etLabel(x.release.at, { year: !!scenario }))} · ${esc(x.series.unit)}, ${adj}, ${esc(x.series.cadence)}</p>
      ${x.notes.map((n) => `<p class="pr-note" data-pr="note-${n.kind}">${esc(n.text)}</p>`).join("")}
      <div class="pr-chartwrap" data-pr="chartwrap"></div>
      <p class="pr-legend"><span class="pr-key pr-key-naive"></span>Naive <b>${formatValue(x.naive.value, x.series.decimals)}</b>
        <span class="pr-key pr-key-spread"></span>Spread <b>${formatValue(x.spread.low, x.series.decimals)} to ${formatValue(x.spread.high, x.series.decimals)}</b></p>
      <div class="pr-fieldswrap"></div>
      <p class="pr-skipped" data-pr="skipped" hidden>${esc(SKIPPED_TEXT)}</p>
      ${scenario ? "" : `<p class="pr-saved" data-pr="saved" hidden><span data-pr="saved-text"></span> <button type="button" class="pr-linkbtn" data-pr="edit-saved">Edit</button></p>
      <p class="pr-err" role="alert" data-pr="withdraw-error" hidden></p>`}
      <nav class="pr-nav">
        <button type="button" class="pr-btn" data-pr="back"${i === 0 ? " disabled" : ""}>← Back</button>
        <button type="button" class="pr-btn" data-pr="skip">Skip</button>
        ${scenario ? "" : `<button type="button" class="pr-btn" data-pr="withdraw" title="Remove your saved Forecast. This Question then counts as Naive." hidden>Withdraw</button>`}
        <button type="button" class="pr-btn pr-primary" data-pr="next">${i === total - 1 ? "Review →" : "Next →"}</button>
      </nav>`;
    const draft = drafts.get(x.id);
    chart = createChart({ host: body.querySelector(".pr-chartwrap"), q: x, draft, onDraft: (d) => store(x, d, "chart") });
    fields = createFields({
      host: body.querySelector(".pr-fieldswrap"), q: x, read: () => drafts.get(x.id), onChange: (d) => store(x, d, "fields"),
      max: scenario ? MAX_VALUE : Infinity,
    });
    syncStatus();
    renderMark();
    addWarmup();
  }

  /** Keep the Draft. `source` is where the edit came from: that view already shows it, the other follows. */
  function store(x, d, source) {
    if (d === null) drafts.clear(x.id);
    else if (!drafts.set(x.id, d)) return;
    else coach.noteDraft();
    st.saveErrors.delete(x.id);
    st.withdrawn.delete(x.id);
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
    if (skipped) {
      skipped.hidden = !drafts.isSkipped(x.id) || !!drafts.get(x.id) || st.saved.has(x.id);
      skipped.textContent = st.withdrawn.has(x.id) ? WITHDRAWN_TEXT : SKIPPED_TEXT;
    }
    const saved = body.querySelector('[data-pr="saved"]');
    const f = st.saved.get(x.id);
    if (saved) {
      saved.hidden = !f;
      if (f) {
        saved.querySelector('[data-pr="saved-text"]').textContent = `Saved: ${rangeText(f, x.series.decimals)} · v${f.version} · receipt ${String(f.receipt).slice(0, 4)}…`;
        saved.querySelector('[data-pr="edit-saved"]').hidden = !!drafts.get(x.id) || locked();
      }
    }
    if (scenario) return; // a Scenario has no saved Forecast to show, withdraw or fail to withdraw
    const withdrawing = st.withdrawing === x.id;
    body.querySelector('[data-pr="skip"]').hidden = !!f;
    const withdraw = body.querySelector('[data-pr="withdraw"]');
    withdraw.hidden = !f || locked();
    withdraw.disabled = withdrawing;
    withdraw.textContent = withdrawing ? "Withdrawing…" : "Withdraw";
    const failure = body.querySelector('[data-pr="withdraw-error"]');
    const code = f ? st.withdrawErrors.get(x.id) : undefined;
    failure.hidden = !code;
    failure.innerHTML = code ? `Not withdrawn. ${errorHtml(code, "withdraw", signInHref(api))}` : "";
    if (!stripOn()) body.querySelector('[data-pr="strip"]')?.remove();
  }

  /** The coach mark to show on Question 1, one at a time. */
  function renderMark() {
    markEl?.remove();
    markEl = null;
    if (st.screen.kind !== "q" || st.screen.i !== 0) return;
    const mark = coach.nextMark();
    if (!mark || (mark.anchor === "skip" && st.saved.has(q(0).id))) return;
    markEl = document.createElement("div");
    markEl.className = `pr-coach pr-coach-${mark.anchor}`;
    markEl.dataset.pr = "coach";
    markEl.dataset.mark = mark.id;
    markEl.setAttribute("role", "note");
    markEl.innerHTML = `<span>${esc(mark.text)}</span><button type="button" data-pr="coach-dismiss" aria-label="Dismiss this tip">×</button>`;
    if (mark.anchor === "skip") body.appendChild(markEl);
    else body.querySelector(".pr-chartwrap").prepend(markEl);
  }

  function renderReview() {
    if (!scenario && remind?.show()) st.remindOffer = true;
    const rows = model.questions.map((x, i) => {
      const draft = drafts.get(x.id);
      const error = draft && st.saveErrors.has(x.id) ? errorText(st.saveErrors.get(x.id), "forecast") : undefined;
      const value = reviewValue({ draft, skipped: drafts.isSkipped(x.id), saved: st.saved.get(x.id), decimals: x.series.decimals, error });
      return reviewRowHtml(x, i, error ? "error" : draftState(x.id), value);
    });
    const { drafts: nDraft, saved: nSaved } = counts();
    const nSkip = model.questions.filter((x) => drafts.isSkipped(x.id) && !st.saved.has(x.id)).length;
    body.innerHTML = `<section class="pr-review" data-pr="review">
        <h2 class="pr-q" tabindex="-1">Review</h2>
        <p class="pr-sub">${nDraft} Draft${nDraft === 1 ? "" : "s"}${nSaved ? ` · ${nSaved} saved` : ""} · ${nSkip} skipped. Anything not answered counts as Naive.</p>
        <ol class="pr-rows">${rows.join("")}</ol>
        ${scenario
          ? `<p class="pr-sub" data-pr="scenario-review">${esc(SCENARIO_LABEL)}. Reveal settles it on the first Prints and keeps your best and latest Points on this device. Nothing is sent anywhere.</p>
        <p class="pr-err" role="alert" data-pr="reveal-error" hidden>${esc(UNSCORABLE_TEXT)}</p>`
          : `<p class="pr-sub" data-pr="save-note">${esc(SAVE_NOTE)}</p>`}
        ${st.remindOffer ? remindOfferHtml(location.origin) : ""}
        <nav class="pr-nav"><button type="button" class="pr-btn" data-pr="back">← Back</button>${scenario ? `<button type="button" class="pr-btn pr-primary" data-pr="reveal">Reveal</button>` : ""}</nav>
      </section>`;
  }

  /** The refusal screen, with the Drafts marked "not saved". The Warm-up button joins once its index is known. */
  function renderRefusal(screen) {
    const rows = model.questions
      .map((x, i) => ({ x, i, draft: drafts.get(x.id) }))
      .filter((r) => r.draft)
      .map(({ x, i, draft }) => reviewRowHtml(x, i, "draft", reviewValue({ draft, decimals: x.series.decimals, notSaved: true })));
    const rowsHtml = rows.length ? rows.join("") : `<li class="pr-sub">You have no Drafts yet.</li>`;
    const paint = (hasScenarios) => {
      body.innerHTML = refusalHtml({ reason: screen.reason, joinsAt: screen.joinsAt, rowsHtml, hasScenarios });
    };
    paint(false);
    scenarios.index().then((index) => {
      if (index?.some((s) => s.id === "warmup-2019") && st.screen === screen && body.isConnected) paint(true);
    });
  }

  function renderLocked() {
    body.innerHTML = `<section class="pr-locked" data-pr="locked">
        <h2 class="pr-q" tabindex="-1">Turn ${esc(model.turn)} is locked</h2>
        <p class="pr-sub">It locked ${esc(etLabel(model.lockAt))}. Forecasts on it are closed, and a Draft that was not saved is gone.</p>
        <ol class="pr-rows">${model.questions.map((x, i) => `<li class="pr-row" data-state="none"><span class="n">${i + 1}</span><span class="t">${esc(x.label)}<small>${esc(x.placeName)}, ${esc(periodLabel(x.period))}</small></span></li>`).join("")}</ol>
      </section>`;
  }

  function renderResults() {
    body.innerHTML = resultsHtml({ title: scenario.title, result: st.result, record: st.record, hasTurn: !!onTurn, share: !!share });
  }

  /** Once revealed only the results (and Rules) show, and results need a Reveal first. */
  const scenarioScreen = (next) => {
    if (st.result) return next.kind === "rules" ? next : { kind: "results" };
    return next.kind === "results" ? { kind: "review" } : next;
  };

  function reveal() {
    const result = scenario.settle((id) => drafts.get(id));
    if (!Number.isFinite(result.total) || !Number.isFinite(result.spreadTotal)) {
      body.querySelector('[data-pr="reveal-error"]').hidden = false;
      return;
    }
    st.result = result;
    st.record = scenarios.results.record(scenario.id, result.total);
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
    return stripOn() ? stripHtml() : "";
  }

  /** A new Player: their session replaces the signed-in-only one, and the visitor lands on Review to save. */
  async function finishSignup(session) {
    const read = session.hasSavedForecast ? await api.forecasts(model.turn) : { ok: true, forecasts: [] };
    if (read.ok) setSession(session, read.forecasts);
    else setSessionError(read.error);
    if (st.open) go({ kind: "review" }, { focus: true });
  }

  function leaveAccount() {
    go(st.accountFrom ?? { kind: "q", i: 0 }, { focus: true });
  }

  /** The Worker deleted the account: the session is gone, and the screen keeps its goodbye until the visitor leaves. */
  function afterDelete() {
    st.session = NO_SESSION;
    st.saved = new Map();
    onSession?.();
    updateHeader();
  }

  /** Show a screen. `focus` moves keyboard focus into the sheet, which user actions do and landing does not. */
  function go(next, { focus = false } = {}) {
    if (!root) return;
    if (scenario) next = scenarioScreen(next);
    if (st.screen.kind === "q" && st.screen.i === 0 && markEl) coach.dismiss(markEl.dataset.mark);
    if (next.kind === "rules" && st.screen.kind !== "rules") st.rulesFrom = st.screen;
    if (ACCOUNT_SCREENS.has(next.kind) && !ACCOUNT_SCREENS.has(st.screen.kind)) st.accountFrom = st.screen;
    const leavingReview = st.screen.kind === "review";
    st.screen = landing(next);
    if (st.screen.kind !== "week") unpin();
    if (leavingReview && st.screen.kind !== "review") st.remindOffer = false;
    share?.close(false);
    st.withdrawErrors.clear();
    clearBody();
    setMenu(false);
    const s = st.screen;
    if (s.kind === "q") renderQuestion(s.i);
    else if (s.kind === "review") renderReview();
    else if (s.kind === "rules") renderRules(body, { onBack: () => go(st.rulesFrom ?? { kind: "q", i: 0 }, { focus: true }) });
    else if (s.kind === "results") renderResults();
    else if (s.kind === "signup") {
      renderSignup(body, {
        api, name: st.signupName, onRegistered: finishSignup,
        onRules(name) {
          st.signupName = name;
          go({ kind: "rules" }, { focus: true });
        },
      });
    } else if (s.kind === "agents") renderAgents(body, { api, model, onBack: leaveAccount });
    else if (s.kind === "delete") renderDelete(body, { api, onDeleted: afterDelete, onBack: leaveAccount });
    else if (s.kind === "week") renderWeek();
    else if (s.kind === "refusal") renderRefusal(s);
    else renderLocked();
    showPlaces(s);
    if (s.kind === "q") place.frame(q(s.i));
    updateHeader();
    if (focus) (body.querySelector(".pr-q") ?? root).focus({ preventScroll: true });
    body.scrollTop = 0;
    root.scrollTop = 0;
    if (s.kind === "week") applyWant();
    else st.want = null;
    onScreen?.();
  }

  /** The screen that really shows: Release week needs its files, and a Turn that has locked has no Question to answer. */
  function landing(next) {
    const wanted = next.kind === "week" && !weekOf() ? { kind: "q", i: 0 } : next;
    if (!locked() || SURVIVES_LOCK.has(wanted.kind)) return wanted;
    return { kind: weekOf() ? "week" : "locked" };
  }

  /** The map shows the places of the Turn on the screen: Release week has its own. */
  function showPlaces(s) {
    const [on, off] = s.kind === "week" && weekPlaceOf() ? [weekPlaceOf(), place] : [place, weekPlaceOf()];
    off?.hide();
    on.show();
  }

  /**
   * Release week for the visitor the session says they are. Until the session has answered, the week is built for nobody,
   * and a signed-in Player would read the spectator text for as long as it takes, so the screen says it is loading.
   */
  function renderWeek() {
    if (!st.sessionKnown) {
      st.timeline = null;
      body.innerHTML = `<section class="pr-week" data-pr="week-loading" aria-busy="true">
        <h2 class="pr-q" tabindex="-1">Release week \u00b7 Turn ${esc(weekOf().turn)}</h2>
        <p class="pr-sub" role="status">Loading your Release week\u2026</p>
      </section>`;
      return;
    }
    const pinned = st.pinned;
    st.timeline = mountTimeline({
      body, week: weekOf(), place: weekPlaceOf(), stateName: st.stateName, canPlay: !locked(), scroller: dockEl ?? body,
      onPlay: () => go({ kind: "q", i: 0 }, { focus: true }),
      onShare: share ? shareWeek : undefined,
      playTurn: pinned?.playTurn ?? null,
    });
  }

  /**
   * The card a link or a map click asked for, {id, expand}, while the week was still loading. It is shown once, by the first
   * draw of the timeline (after the scroll of `go`, which would undo it), and it is dropped when the visitor leaves the week.
   */
  function applyWant() {
    const want = st.want;
    if (!want || !st.timeline) return;
    st.want = null;
    if (weekOf()?.questions.some((c) => c.q.id === want.id)) st.timeline.reveal(want.id, { expand: want.expand });
  }

  /** The link and the card a Share button of the timeline stands for: {turn, player, question}, player null for a /t/ link. */
  function shareWeek(t, button) {
    const w = weekOf();
    if (!share || !w) return;
    const c = t.question ? w.questions.find((x) => x.q.id === t.question) : null;
    share.open({
      title: c ? `Question card \u00b7 ${c.q.title}` : `Turn card \u00b7 ${w.turn}`,
      link: resultLink(location.origin, t),
      fileName: c ? `question-${fileSlug(t.question)}.png` : `turn-${w.turn}.png`,
      spec: (cards) => (c ? cards.questionCardSpec(w, t.question, t.player) : cards.turnCardSpec(w, t.player)),
    }, button);
  }

  /** A Scenario's result card, stamped as practice. Its link opens the Scenario, never an /r/ path. */
  function shareScenario(button) {
    if (!share || !scenario || !st.result) return;
    share.open({
      title: `${scenario.title} \u00b7 results`,
      link: scenarioLink(location.origin, scenario.id),
      fileName: `scenario-${fileSlug(scenario.id)}.png`,
      spec: (cards) => cards.scenarioCardSpec({ title: scenario.title, result: st.result }),
    }, button);
  }

  const step = (d) => {
    const s = st.screen;
    if (s.kind !== "q") return;
    const i = s.i + d;
    if (i >= 0 && i < total) go({ kind: "q", i }, { focus: true });
  };

  /** Save every Draft. The rows show each result, and the Drafts that failed stay with their reason. */
  async function save() {
    if (st.saving || locked() || !st.session.player) return;
    st.saving = true;
    st.saveErrors = new Map();
    const hadSaved = st.session.hasSavedForecast;
    st.remindOffer = false; // an offer left on Review from an earlier save does not stay under a later one
    if (st.screen.kind === "review") go(st.screen);
    else updateHeader();
    const { attempted, failed } = await saveDrafts({ questions: model.questions, drafts, saved: st.saved, api });
    st.saving = false;
    st.saveErrors = failed;
    if (failed.size < attempted) {
      st.session = { ...st.session, hasSavedForecast: true };
      // A Player's first save earns the reminder offer, whatever screen it was pressed on. Review shows it, once, the next time it renders.
      if (!hadSaved) remind?.earn();
    }
    if ([...failed.values()].includes("no_session")) st.session = NO_SESSION;
    onSession?.();
    if (st.open && st.screen.kind === "review") go(st.screen);
    else syncStatus();
  }

  /** Withdraw the saved Forecast on `x`. The Question reads as skipped only once the Worker has answered ok. */
  async function withdraw(x) {
    if (st.withdrawing || locked() || !st.saved.has(x.id)) return;
    st.withdrawing = x.id;
    st.withdrawErrors.delete(x.id);
    syncStatus();
    const res = await api.deleteForecast(x.id);
    st.withdrawing = null;
    if (res.ok) {
      st.saved.delete(x.id);
      drafts.skip(x.id);
      st.withdrawn.add(x.id);
      coach.dismiss("skip");
    } else {
      st.withdrawErrors.set(x.id, res.error);
      if (res.error === "no_session") st.session = NO_SESSION;
    }
    onSession?.();
    if (!st.open) return;
    if (st.screen.kind === "review") go(st.screen);
    else syncStatus();
  }

  /** A click anywhere on the page but the menu and its button closes the menu, the map and the top bar included. */
  function onDocumentClick(e) {
    if (!e.target.closest?.('[data-pr="account-menu"], [data-pr="account-open"]')) setMenu(false);
  }

  function onClick(e) {
    const t = e.target.closest("[data-pr]");
    if (!t) return;
    const s = st.screen;
    switch (t.dataset.pr) {
      case "close": close(); return returnFocus?.();
      case "view-turn": return go({ kind: "q", i: 0 }, { focus: true });
      case "view-week": return go({ kind: "week" }, { focus: true });
      case "rules-open": return go({ kind: "rules" }, { focus: true });
      case "strip-rules": e.preventDefault(); return go({ kind: "rules" }, { focus: true });
      case "account-open": return setMenu(root.querySelector('[data-pr="account-menu"]').hidden);
      case "menu-agents":
      case "menu-delete": return go({ kind: menuChoice(t.dataset.pr) }, { focus: true });
      case "finish-signup":
      case "account-name": return go({ kind: "signup" }, { focus: true });
      case "account-retry":
      case "retry": return retrySession();
      case "save": return void save();
      case "edit-saved": {
        const x = q(s.i);
        const f = st.saved.get(x.id);
        if (f) store(x, draftOfSaved(f), "edit");
        return;
      }
      case "dot": return go({ kind: "q", i: Number(t.dataset.i) }, { focus: true });
      case "dot-review": return go({ kind: "review" }, { focus: true });
      case "row": return go({ kind: "q", i: Number(t.dataset.i) }, { focus: true });
      case "coach-dismiss": coach.dismiss(markEl.dataset.mark); return renderMark();
      case "back":
        return s.kind === "review" ? go({ kind: "q", i: total - 1 }, { focus: true }) : step(-1);
      case "withdraw": return s.kind === "q" ? void withdraw(q(s.i)) : undefined;
      case "skip":
        if (s.kind !== "q") return;
        st.withdrawn.delete(q(s.i).id);
        drafts.skip(q(s.i).id);
        coach.dismiss("skip");
        return s.i === total - 1 ? go({ kind: "review" }, { focus: true }) : step(1);
      case "next":
        return s.i === total - 1 ? go({ kind: "review" }, { focus: true }) : step(1);
      case "reveal": return reveal();
      case "replay": return replay();
      case "share-scenario": return shareScenario(t);
      case "remind-dismiss":
        st.remindOffer = false;
        return go(st.screen);
      case "scenarios-toggle":
        st.listOpen = !st.listOpen;
        return paintList();
      case "scenario-open": return onScenario?.(t.dataset.id);
      case "turn-open": return onTurn?.();
      case "warmup":
      case "warmup-play":
        e.preventDefault();
        return onScenario?.("warmup-2019");
    }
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
    step(e.key === "ArrowRight" ? 1 : -1);
  }

  function open(next, { focus = false, entry = false } = {}) {
    if (app.mode === "city") app.setMode(null); // the City View uses the same dock
    dockEl = app.ui.dock("right", { width: WIDTH, label });
    dockEl.classList.add("pr-dock");
    dockEl.replaceChildren();
    buildRoot();
    dockEl.appendChild(root);
    st.open = true;
    document.addEventListener("click", onDocumentClick, true);
    st.entry = entry && next?.kind === "q" ? next.i : null;
    go(next ?? st.screen, { focus });
    if (focus) root.focus({ preventScroll: true });
  }

  function close() {
    if (!st.open) return;
    st.open = false;
    st.want = null;
    unpin();
    share?.close(false);
    st.entry = null;
    document.removeEventListener("click", onDocumentClick, true);
    chart?.destroy();
    chart = null;
    if (dockEl?.contains(root)) {
      dockEl.classList.remove("pr-dock");
      app.ui.undock("right");
    }
    root = null;
    place.hide();
    st.weekPlace?.hide();
    onScreen?.();
  }

  /** Another view took the dock (the City View): the sheet is closed without touching the dock. */
  function lostDock() {
    if (!st.open || root?.isConnected) return;
    st.open = false;
    st.want = null;
    unpin();
    share?.close(false);
    st.entry = null;
    document.removeEventListener("click", onDocumentClick, true);
    chart = null;
    root = null;
    dockEl?.classList.remove("pr-dock");
    place.hide();
    st.weekPlace?.hide();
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
    if (!onRetrySession || !st.session.error || st.session.retrying) return;
    st.session = { ...st.session, retrying: true };
    updateHeader();
    onRetrySession();
  }

  /** The session and the visitor's saved Forecasts have arrived, or changed. */
  function setSession(session, forecasts) {
    const first = !st.sessionKnown || !!st.session.error; // the first answer that is not an error
    st.session = session;
    st.saved = new Map(forecasts.map((f) => [f.question, f]));
    onSession?.(); // may pin the week again for this visitor: while the session is unknown that redraws the loading screen
    st.sessionKnown = true;
    if (!st.open) return;
    // The first answer is the visitor back from GitHub, on whatever screen the return link named: the name form opens there.
    // A later answer opens it only from Review, so it never pulls a visitor off a Question they chose to read.
    const nameless = session.signedIn && !session.player && !locked();
    if (nameless && (first || st.screen.kind === "review")) go({ kind: "signup" });
    else if (st.screen.kind === "review") go(st.screen);
    else if (first && st.screen.kind === "week") go(st.screen, { focus: !!root?.contains(root.ownerDocument?.activeElement) });
    else syncStatus();
  }

  /**
   * Release week arrived or changed: `week` is the model of week.js, or null when the Turn has none. `weekPlace` is the
   * map side of its Questions and `stateName` names a state. A Turn that has locked shows it at once.
   */
  function setWeek(week, { weekPlace, stateName } = {}) {
    st.week = week;
    if (weekPlace) st.weekPlace = weekPlace;
    if (stateName && !st.pinned) st.stateName = stateName;
    if (!st.open) return;
    if (st.pinned) {
      updateHeader();
      return;
    }
    const kind = st.screen.kind;
    if (kind === "week" && week && st.timeline) st.timeline.update(week);
    else if ((kind === "week" && !week) || (kind === "locked" && week)) go(kind === "week" ? { kind: "q", i: 0 } : { kind: "week" });
    else updateHeader();
  }

  return {
    open,
    close,
    lostDock,
    go,
    setSession,
    setSessionError,
    setWeek,
    /**
     * Scroll the Release-week card of a Question into view and mark it, as a click on its place on the map does. While the week
     * still reads "Loading your Release week" the request waits for the first draw of the timeline.
     */
    revealCard(id, { expand = false } = {}) {
      if (!st.open || st.screen.kind !== "week") return;
      st.want = { id, expand };
      applyWant();
    },
    /**
     * Show a Release week the sheet does not follow: a link to an older Turn, or to another Player's results. `pinned` is
     * {week, weekPlace, stateName, playTurn, expand}: the week model, its places on the map, how it names a state, the open
     * Turn the Play button goes to, and a Question to open. The week stays until the visitor leaves it, and then
     * `onUnpin()` runs. Pinning a newer model of the same week redraws it in place.
     */
    pinWeek(pinned) {
      if (st.pinned && st.pinned.weekPlace !== pinned.weekPlace) st.pinned.weekPlace?.hide();
      st.pinned = pinned;
      st.stateName = pinned.stateName ?? st.stateName;
      if (pinned.expand) st.want = { id: pinned.expand, expand: true };
      if (!st.open) return;
      if (st.screen.kind === "week" && st.timeline) {
        st.timeline.update(pinned.week);
        updateHeader();
        applyWant();
      } else go({ kind: "week" });
    },
    get week() { return st.week; },
    /** The session the sheet holds: {player, signedIn, hasSavedForecast}, plus `error` when it could not be read. */
    get session() { return st.session; },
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
    get saved() { return st.saved; },
    /** Jump to a Question, as a map click on its place does. */
    showQuestion(x) {
      if (st.open && st.screen.kind === "results") {
        root.querySelector(`[data-pr="result"][data-i="${x.index}"]`)?.scrollIntoView({ block: "nearest" });
      } else if (st.open) go({ kind: "q", i: x.index }, { focus: false });
      else open({ kind: "q", i: x.index });
    },
    /** The clock moved: the countdown, and the lock itself. */
    tick() {
      if (!st.open) return;
      if (locked() && st.screen.kind !== "locked" && !SURVIVES_LOCK.has(st.screen.kind)) go({ kind: "locked" });
      else updateHeader();
    },
  };
}
