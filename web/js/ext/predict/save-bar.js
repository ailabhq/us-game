// The save bar at the bottom of the sheet, and the one Save it offers: Drafts go to the Worker, one PUT each.
import { esc } from "../../format.js";
import { errorText, signInHref } from "./account.js";
import { NO_SESSION } from "./account-line.js";
import { effective } from "./drafts.js";

/** The Save button's text: "Save 3 Forecasts". */
export const saveLabel = (n) => `Save ${n} Forecast${n === 1 ? "" : "s"}`;

const draftsText = (n) => `${n} draft${n === 1 ? "" : "s"}`;
const bold = (text) => ({ bold: text });

/**
 * The save bar is a function of the account stage and what the visitor holds: one message, and at most one action, whose
 * label names the next step. `message` is plain strings and {bold} spans. `state` is "todo", "error" (a save came back
 * refused, or the account could not be read) or "done" (everything answered is saved). No stage but the three of a
 * visitor who can still save, and the one that could not be read, has a bar, so the name form, a locked Turn and a
 * Scenario show none.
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

/**
 * The bar and the Save of one sheet. `paint(shows)` writes the bar for the screen on view, and `save()` saves every Draft:
 * the rows show each result, and the Drafts that failed stay with their reason in `visitor.refused`. `beforeSave()` runs
 * first, so an offer left on Review from an earlier save does not stay under a later one.
 */
export function createSaveBar(env, { beforeSave }) {
  const { model, drafts, api, mode, visitor } = env;
  let saving = false;
  let markup = null;

  return {
    /** The root was built again: its bar is empty. */
    reset() {
      markup = null;
    },
    /** The bar shows on the screens that ask for it, in the stages that have one. Its markup is written only when it changed. */
    paint(shows) {
      const bar = env.root.querySelector('[data-pr="bar"]');
      if (!bar) return;
      const { drafts: nDraft, saved: nSaved } = env.counts();
      const { session } = visitor;
      const spec = shows
        ? saveBar(env.stage(), { nDraft, nSaved, saving, failed: visitor.refused.size, error: session.error ?? null, retrying: !!session.retrying })
        : null;
      const html = spec ? saveBarHtml(spec, signInHref(api)) : "";
      env.root.classList.toggle("pr-barred", !!spec);
      bar.hidden = !spec;
      if (spec) bar.dataset.state = spec.state;
      if (markup !== html) {
        markup = html;
        bar.innerHTML = html;
      }
      if (env.busy()) bar.setAttribute("inert", "");
      else bar.removeAttribute("inert");
    },
    async save() {
      if (saving || env.locked() || !visitor.session.player) return;
      saving = true;
      visitor.refused = new Map();
      const hadSaved = visitor.session.hasSavedForecast;
      beforeSave();
      if (env.screen().kind === "review") env.go(env.screen());
      else env.refresh();
      const { attempted, failed } = await saveDrafts({ questions: model.questions, drafts, saved: visitor.saved, api });
      saving = false;
      visitor.refused = failed;
      if (failed.size < attempted) {
        visitor.session = { ...visitor.session, hasSavedForecast: true };
        // A Player's first save earns the reminder offer, whatever screen it was pressed on. Review shows it, once, the next time it renders.
        if (!hadSaved) mode.remind?.earn();
      }
      if ([...failed.values()].includes("no_session")) visitor.session = NO_SESSION;
      env.changed();
      env.redraw();
    },
  };
}
