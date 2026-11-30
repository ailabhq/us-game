// The account line under the Lock line, and the stage of the account that the save bar reads too.
import { esc } from "../../format.js";
import { SCENARIO_LABEL } from "./scenarios.js";

export const NO_SESSION = { player: null, signedIn: false, hasSavedForecast: false };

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
