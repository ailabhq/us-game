// The account in the Turn sheet: the sign-up screen (#20 point 3), the refusal screen (#20 point 4), the account menu
// and its two screens, "My Agents" (#19, #9 point 3) and "Delete account". Each screen renders into a div of its own
// inside the element it is given, so its listeners go with the screen. It takes the API as `api`. A value from the API
// goes into the DOM through esc or textContent and never as markup.
import { esc } from "../../format.js";
import { AGENT_LINK } from "./coach.js";
import { dateLabel, periodLabel, rangeText } from "./data.js";

const SESSION_ENDED = "Your session ended.";
const SIGN_IN_AGAIN = "Sign in with GitHub again";

const ERRORS = {
  network: "Could not reach the server. Check your connection and try again.",
  timeout: "The server took too long to answer. Try again in a moment.",
  no_session: `${SESSION_ENDED} ${SIGN_IN_AGAIN}.`,
  forbidden: "The server refused this request. Reload the page and try again.",
  name_taken: "That name is taken. Names are unique, ignoring case.",
  name_reserved: "That name is reserved. Pick another.",
  invalid_name: "A name needs 1 to 40 characters, with no invisible or control characters.",
  no_player: "Choose your name first. This GitHub account has no Player yet.",
  already_registered: "This GitHub account already has a Player. Reload the page.",
  account_deleted: "This GitHub account was deleted from the game and can't start a new Player.",
  attestation_required: "Tick the box to promise that no human will edit this Agent's Forecasts.",
  agent_limit: "You already run 3 active Agents. Retire one to add another.",
  agent_retired: "This Agent is retired, so it has no token.",
  locked: "This Question has locked and takes no more Forecasts.",
  bad_forecast: "The server refused these numbers. Low, median and high must be in order.",
  conflict: "Another save for this Question landed first. Save again.",
  internal: "The server failed. Try again in a moment.",
};

/** Codes whose words depend on the call that got them. A 404 means one thing for an Agent and another for a Forecast. */
const SCOPED = {
  agent: { not_found: "That Agent is not yours, or no longer exists." },
  forecast: { not_found: "This Question isn't open for saving yet. Try again once the Turn's Questions have been published." },
  withdraw: { not_found: "The server holds no saved Forecast for this Question to withdraw." },
};

/** What a visitor reads for an error code from the Worker, or from api.js (`network`, `http_<status>`). `scope` names the call. */
export const errorText = (code, scope) => SCOPED[scope]?.[code] ?? ERRORS[code] ?? `Something went wrong (${code}).`;

/** Where sign-in comes back to: Review, on this page. */
export const signInHref = (api) => api.signInUrl(`${location.pathname}${location.search}#turn=review`);

/** An error as markup for a line that can hold a link. A lost session gets the way to sign in again. */
export function errorHtml(code, scope, href) {
  if (code !== "no_session") return esc(errorText(code, scope));
  return `${esc(SESSION_ENDED)} <a class="pr-errlink" data-pr="signin" href="${esc(href)}">${esc(SIGN_IN_AGAIN)}</a>.`;
}

const MAX_NAME = 40;

// --- sign-up -----------------------------------------------------------------------------------------------------

/** The one line #20 point 3 asks for. Plain text: the link to the Rules follows it, so the line is not mistaken for a tick box. */
export const HONOUR_LINE = "One person, one human Player. Any tools allowed; you decide.";

export function signupHtml({ name, error, busy, href }) {
  return `<section class="pr-signup" data-pr="signup">
      <h2 class="pr-q" tabindex="-1">Choose your name</h2>
      <p class="pr-sub">A name is needed before anything can be saved, and the League shows it, never your GitHub login. Registering saves no Forecast, and your Drafts stay on this device until you press Save next.</p>
      <form class="pr-form" data-pr="signup-form" novalidate>
        <label class="pr-field">Display name
          <input type="text" data-pr="signup-name" value="${esc(name)}" maxlength="${MAX_NAME}" autocomplete="nickname" spellcheck="false"${error ? ' aria-invalid="true"' : ""}></label>
        <p class="pr-err" role="alert" data-pr="signup-error"${error ? "" : " hidden"}>${error ? errorHtml(error, "signup", href) : ""}</p>
        <p class="pr-sub">${esc(HONOUR_LINE)} <a href="#turn=rules" data-pr="signup-rules">Read the Rules</a></p>
        <button type="submit" class="pr-btn pr-primary" data-pr="signup-submit"${busy ? " disabled" : ""}>${busy ? "Registering…" : "Register and continue"}</button>
      </form>
    </section>`;
}

/**
 * Fill `parent` with the sign-up screen. `onRegistered(session)` gets the new session, `onRules(name)` leaves for the
 * Rules and gets the name typed so far, so the visitor can come back to it.
 */
export function renderSignup(parent, { api, name, onRegistered, onRules }) {
  const host = parent.appendChild(document.createElement("div"));
  const state = { name, error: null, busy: false };
  const draw = () => {
    host.innerHTML = signupHtml({ ...state, href: signInHref(api) });
    const input = host.querySelector('[data-pr="signup-name"]');
    input.addEventListener("input", () => { state.name = input.value; });
    if (state.error) input.focus();
  };
  host.addEventListener("click", (e) => {
    if (!e.target.closest('[data-pr="signup-rules"]')) return;
    e.preventDefault();
    onRules(state.name);
  });
  host.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (state.busy) return;
    state.busy = true;
    state.error = null;
    draw();
    const res = await api.register(state.name);
    state.busy = false;
    if (res.ok) return onRegistered(res.session);
    if (res.error === "already_registered") {
      const read = await api.session();
      if (read.ok && read.session.player) return onRegistered(read.session);
    }
    state.error = res.error;
    draw();
  });
  draw();
}

// --- refusal -----------------------------------------------------------------------------------------------------

/** The refusal screen's words for a `signin_error`. `joinsAt` is the ISO instant the account can join. `hasScenarios` says a Scenario can be played now. */
export function refusalText(reason, joinsAt, hasScenarios = false) {
  if (reason === "account_too_new") {
    const date = dateLabel(joinsAt);
    return {
      title: date ? `Your GitHub account can join on ${date}.` : "Your GitHub account is too new to join yet.",
      body: `An account must be 90 days old to play, so one person can't run many.${hasScenarios ? " Until then you can play a Scenario, which needs no account." : ""}`,
    };
  }
  if (reason === "account_deleted") {
    return { title: "This GitHub account was deleted from the game.", body: "A deleted account can't start a new Player." };
  }
  if (reason === "access_denied") {
    return { title: "You cancelled the GitHub sign-in.", body: "Nothing was saved. You can sign in again from Review." };
  }
  return { title: "The GitHub sign-in did not finish.", body: "Nothing was saved." };
}

/**
 * The refusal screen. `rowsHtml` holds the Drafts, already marked "not saved". The Warm-up link is the primary action
 * once the Scenario index is known to exist.
 */
export function refusalHtml({ reason, joinsAt, rowsHtml, hasScenarios }) {
  const { title, body } = refusalText(reason, joinsAt, hasScenarios);
  const warm = reason !== "access_denied" && hasScenarios
    ? `<a class="pr-btn pr-primary pr-signin" data-pr="warmup-play" href="#scenario=warmup-2019">Play the Warm-up 2019 Scenario</a>`
    : "";
  return `<section class="pr-refusal" data-pr="refusal" data-reason="${esc(reason)}">
      <h2 class="pr-q" tabindex="-1">${esc(title)}</h2>
      <p class="pr-sub">${esc(body)}</p>
      ${warm}
      <p class="pr-sub">Your Drafts stay on this device until the Lock. They are not saved.</p>
      <ol class="pr-rows">${rowsHtml}</ol>
    </section>`;
}

// --- the menu ---------------------------------------------------------------------------------------------------

const MENU = [
  { id: "agents", label: "My Agents" },
  { id: "delete", label: "Delete account" },
];

export function menuHtml() {
  return MENU.map((m) => `<button type="button" role="menuitem" class="pr-menuitem" data-pr="menu-${m.id}">${esc(m.label)}</button>`).join("");
}

/** The menu item a click landed on: "agents", "delete" or null. */
export const menuChoice = (dataPr) => MENU.find((m) => `menu-${m.id}` === dataPr)?.id ?? null;

// --- My Agents --------------------------------------------------------------------------------------------------

export const MAX_ACTIVE_AGENTS = 3;

export function tokenPanelHtml({ name, token, rotated, copied, copyFailed }) {
  return `<div class="pr-token" data-pr="token-panel" role="status">
      <p><b>${esc(name)}</b> has a ${rotated ? "new " : ""}token. It is shown once, so copy it now. The site keeps only a hash.</p>
      <code class="pr-tokentext" data-pr="token">${esc(token)}</code>
      <div class="pr-nav">
        <button type="button" class="pr-btn pr-primary" data-pr="token-copy">${copied ? "Copied" : "Copy token"}</button>
        <button type="button" class="pr-btn" data-pr="token-done">I have saved it</button>
      </div>
      ${copyFailed ? `<p class="pr-err" role="alert">Copying failed. Select the token above and copy it by hand.</p>` : ""}
      <p class="pr-sub">Send it as <code>Authorization: Bearer &lt;token&gt;</code>. <a href="${esc(AGENT_LINK.href)}" target="_blank" rel="noopener">${esc(AGENT_LINK.text)}</a></p>
    </div>`;
}

/** An Agent's Forecasts for the Turn, read-only: rows of text with nothing to press. */
export function agentForecastsHtml(forecasts, questions) {
  if (!forecasts.length) return `<p class="pr-sub" data-pr="agent-none">No Forecasts in this Turn.</p>`;
  const byId = new Map(questions.map((x) => [x.id, x]));
  const rows = forecasts.map((f) => {
    const x = byId.get(f.question);
    const what = x ? `${esc(x.label)}<small>${esc(x.placeName)}, ${esc(periodLabel(x.period))}</small>` : esc(f.question);
    const value = `${rangeText(f, x?.series.decimals ?? 3)} · v${f.version} · receipt ${String(f.receipt).slice(0, 4)}…${f.model ? ` · ${f.model}` : ""}`;
    return `<li class="pr-afc" data-pr="agent-forecast" data-q="${esc(f.question)}"><span class="t">${what}</span><span class="v">${esc(value)}</span></li>`;
  });
  return `<ul class="pr-afcs" data-pr="agent-forecast-list">${rows.join("")}</ul>`;
}

/** One Agent of the owner's. `open` shows its Forecasts, `confirm` asks before a retire. */
export function agentRowHtml(agent, { open, forecastsHtml, confirm, busy }) {
  const retired = agent.retiredAt !== null;
  const dis = busy ? " disabled" : "";
  const when = `Created ${dateLabel(agent.createdAt) ?? "earlier"}${retired ? ` · retired ${dateLabel(agent.retiredAt) ?? ""}` : ""}`;
  const acts = retired
    ? ""
    : confirm
      ? `<span class="pr-sub">Retire for good? Its token stops and it can never forecast again, and it keeps its record.</span>
         <button type="button" class="pr-btn pr-danger" data-pr="agent-retire-yes"${dis}>Retire</button>
         <button type="button" class="pr-btn" data-pr="agent-retire-no">Cancel</button>`
      : `<button type="button" class="pr-btn" data-pr="agent-rotate"${dis} title="The old token stops working at once">Rotate token</button>
         <button type="button" class="pr-btn" data-pr="agent-retire"${dis}>Retire</button>`;
  return `<li class="pr-agent" data-pr="agent" data-id="${esc(agent.id)}" data-state="${retired ? "retired" : "active"}">
      <div class="pr-agent-head"><b>${esc(agent.name)}</b><small>${esc(when)}</small></div>
      <div class="pr-agent-acts">
        <button type="button" class="pr-btn" data-pr="agent-forecasts" aria-expanded="${open ? "true" : "false"}">${open ? "Hide Forecasts" : "Forecasts"}</button>${acts}
      </div>
      ${open ? `<div class="pr-agent-fc">${forecastsHtml ?? `<p class="pr-sub">Loading…</p>`}</div>` : ""}
    </li>`;
}

/** What a token can do, from the Worker: act as that one Agent on its session and its own Forecasts, and nothing of the owner's. */
export const TOKEN_LINE = "Its token can save, read and withdraw that Agent's own Forecasts and check its session. It can't manage your account or your other Agents.";

export function agentsHtml(s, { questions, turn, href }) {
  const active = s.agents?.filter((a) => a.retiredAt === null) ?? [];
  const retired = s.agents?.filter((a) => a.retiredAt !== null) ?? [];
  const row = (a) =>
    agentRowHtml(a, {
      open: s.open.has(a.id),
      forecastsHtml: s.forecasts.has(a.id) ? agentForecastsHtml(s.forecasts.get(a.id), questions) : null,
      confirm: s.confirm === a.id,
      busy: s.busy,
    });
  const list = s.agents === null
    ? `<p class="pr-sub">${s.error ? "" : "Loading your Agents…"}</p>`
    : `<h3>Active · ${active.length} of ${MAX_ACTIVE_AGENTS}</h3>
       ${active.length ? `<ul class="pr-agents" data-pr="agents-active">${active.map(row).join("")}</ul>` : `<p class="pr-sub">No active Agents.</p>`}
       ${retired.length ? `<h3>Retired</h3><ul class="pr-agents" data-pr="agents-retired">${retired.map(row).join("")}</ul>` : ""}`;
  return `<section class="pr-account" data-pr="agents">
      <button type="button" class="pr-btn" data-pr="account-back">← Back</button>
      <h2 class="pr-q" tabindex="-1">My Agents</h2>
      <p class="pr-sub">An Agent is a program that plays as its own Player in Turn ${esc(turn)}. ${esc(TOKEN_LINE)} <a href="${esc(AGENT_LINK.href)}" target="_blank" rel="noopener">${esc(AGENT_LINK.text)}</a></p>
      ${s.token ? tokenPanelHtml(s.token) : ""}
      <p class="pr-err" role="alert" data-pr="agents-error"${s.error ? "" : " hidden"}>${s.error ? errorHtml(s.error, "agent", href) : ""}</p>
      <form class="pr-form" data-pr="agent-form" novalidate>
        <label class="pr-field">New Agent's name
          <input type="text" data-pr="agent-name" value="${esc(s.form.name)}" maxlength="${MAX_NAME}" spellcheck="false" autocomplete="off"></label>
        <label class="pr-check"><input type="checkbox" data-pr="agent-attest"${s.form.attested ? " checked" : ""}>
          I promise that no human edits this Agent's Forecasts.</label>
        <button type="submit" class="pr-btn pr-primary" data-pr="agent-create"${s.busy ? " disabled" : ""}>Create Agent</button>
      </form>
      ${list}
    </section>`;
}

/**
 * Fill `parent` with "My Agents": create an Agent, copy its token once, rotate, retire, and read each Agent's Forecasts
 * for the open Turn. `model` is the Turn the sheet shows. `onBack()` leaves the screen.
 */
export function renderAgents(parent, { api, model, onBack }) {
  const host = parent.appendChild(document.createElement("div"));
  const s = { agents: null, error: null, form: { name: "", attested: false }, token: null, open: new Set(), forecasts: new Map(), confirm: null, busy: false };
  const draw = () => {
    host.innerHTML = agentsHtml(s, { questions: model.questions, turn: model.turn, href: signInHref(api) });
    const name = host.querySelector('[data-pr="agent-name"]');
    name.addEventListener("input", () => { s.form.name = name.value; });
    host.querySelector('[data-pr="agent-attest"]').addEventListener("change", (e) => { s.form.attested = e.target.checked; });
  };
  const refresh = async () => {
    const res = await api.agents();
    if (res.ok) s.agents = res.agents;
    else s.error = res.error;
  };
  /** Run one change, then show the list again with what the server now holds. */
  const act = async (work) => {
    s.busy = true;
    s.error = null;
    draw();
    await work();
    await refresh();
    s.busy = false;
    draw();
  };
  const find = (id) => s.agents?.find((a) => a.id === id);

  async function toggleForecasts(id) {
    if (s.open.has(id)) {
      s.open.delete(id);
      return draw();
    }
    s.open.add(id);
    draw();
    const res = await api.agentForecasts(id, model.turn);
    if (res.ok) s.forecasts.set(id, res.forecasts);
    else {
      s.open.delete(id);
      s.error = res.error;
    }
    draw();
  }

  async function copyToken() {
    try {
      await navigator.clipboard.writeText(s.token.token);
      s.token = { ...s.token, copied: true, copyFailed: false };
    } catch {
      s.token = { ...s.token, copied: false, copyFailed: true };
    }
    draw();
  }

  host.addEventListener("click", (e) => {
    const t = e.target.closest("[data-pr]");
    if (!t) return;
    const id = t.closest("[data-pr=agent]")?.dataset.id;
    switch (t.dataset.pr) {
      case "account-back": return onBack();
      case "token-copy": return void copyToken();
      case "token-done": s.token = null; return draw();
      case "agent-forecasts": return void toggleForecasts(id);
      case "agent-retire": s.confirm = id; return draw();
      case "agent-retire-no": s.confirm = null; return draw();
      case "agent-retire-yes":
        s.confirm = null;
        return void act(async () => {
          const res = await api.retireAgent(id);
          if (!res.ok) s.error = res.error;
        });
      case "agent-rotate":
        return void act(async () => {
          const res = await api.rotateAgent(id);
          if (res.ok) s.token = { name: find(id)?.name ?? res.agent.name, token: res.token, rotated: true, copied: false, copyFailed: false };
          else s.error = res.error;
        });
    }
  });

  host.addEventListener("submit", (e) => {
    e.preventDefault();
    if (s.busy) return;
    void act(async () => {
      const res = await api.createAgent(s.form.name, s.form.attested);
      if (!res.ok) {
        s.error = res.error;
        return;
      }
      s.token = { name: res.agent.name, token: res.token, rotated: false, copied: false, copyFailed: false };
      s.form = { name: "", attested: false };
    });
  });

  draw();
  void refresh().then(draw);
}

// --- Delete account -------------------------------------------------------------------------------------------

export function deleteHtml({ error, busy, deleted, href }) {
  if (deleted) {
    return `<section class="pr-account" data-pr="deleted">
        <h2 class="pr-q" tabindex="-1">Your account is deleted</h2>
        <p class="pr-sub">You are signed out. Your Agents are retired and their tokens stopped. The GitHub account you used can't start a new Player.</p>
        <div class="pr-nav"><button type="button" class="pr-btn pr-primary" data-pr="deleted-back">Back to the Turn</button></div>
      </section>`;
  }
  return `<section class="pr-account" data-pr="delete">
      <button type="button" class="pr-btn" data-pr="account-back">← Back</button>
      <h2 class="pr-q" tabindex="-1">Delete account</h2>
      <p class="pr-sub">This deletes your Player and signs you out. Your Agents are retired and their tokens stop. Your unpublished Forecast versions are deleted. Forecasts published at a Lock stay in the public record under an anonymous name. The GitHub account you signed in with can never start a new Player.</p>
      <p class="pr-err" role="alert" data-pr="delete-error"${error ? "" : " hidden"}>${error ? errorHtml(error, "delete", href) : ""}</p>
      <div class="pr-nav">
        <button type="button" class="pr-btn" data-pr="account-back">Cancel</button>
        <button type="button" class="pr-btn pr-danger" data-pr="delete-confirm"${busy ? " disabled" : ""}>${busy ? "Deleting…" : "Delete my account"}</button>
      </div>
    </section>`;
}

/** The confirmation screen. `onDeleted()` runs once the Worker has deleted the account, and `onBack()` leaves. */
export function renderDelete(parent, { api, onDeleted, onBack }) {
  const host = parent.appendChild(document.createElement("div"));
  const s = { error: null, busy: false, deleted: false };
  const draw = () => { host.innerHTML = deleteHtml({ ...s, href: signInHref(api) }); };
  host.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-pr]");
    if (!t) return;
    if (t.dataset.pr === "account-back" || t.dataset.pr === "deleted-back") return onBack();
    if (t.dataset.pr !== "delete-confirm" || s.busy) return;
    s.busy = true;
    s.error = null;
    draw();
    const res = await api.deleteAccount();
    s.busy = false;
    if (res.ok) {
      s.deleted = true;
      onDeleted();
    } else s.error = res.error;
    draw();
  });
  draw();
}
