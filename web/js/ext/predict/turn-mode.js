// The live Turn as a mode of the sheet. A mode is the data the screens read, so a screen never asks "is this a Scenario?":
// it reads what the mode holds. The sheet of a Scenario gets scenario.js's `scenarioMode`, with these fields:
//   label, title, closeLabel    the dock's label, the header's title and the close button's name
//   chrome                      the markup of what only an account has: {accountButton, accountMenu, views, bar}
//   practice                    no account, whatever the session says: the account line reads "Scenario"
//   lockAt                      when the Turn locks, Infinity for no Lock
//   lockLine({week, locked, t}) the line under the title; `week` is the Release week on screen, else null
//   coach                       the first-visit help of this sheet
//   years                       dates carry their year
//   maxValue                    the largest number a field takes
//   intro                       {html(env), mount(body, env), sync(body, env)}: what sits above the first Question
//   savedLines, withdrawButton  the markup of a Question's saved line and its withdraw error, and of its Withdraw button
//   review                      {note, action}: the line under Review's rows, and the button beside Back
//   remind                      the reminder offer that follows a first save, or null
import { esc } from "../../format.js";
import { menuHtml } from "./account.js";
import { countdown } from "./chip.js";
import { AGENT_LINK, stripText } from "./coach.js";
import { etLabel } from "./data.js";

/** The line under the rows on Review: what a saved Forecast is. The bar holds the one Save. */
const SAVE_NOTE = "Drafts stay on this device until you save. A saved Forecast goes public under your name at Lock. You can edit it and save it again until then.";

export function turnMode({ model, coach, remind }) {
  const stripOn = (env) => coach.stripVisible(env.visitor.session.hasSavedForecast);
  return {
    label: `Turn ${model.turn}`,
    title: `Turn ${model.turn}`,
    closeLabel: "Close the Turn sheet",
    chrome: {
      accountButton: `<button type="button" class="pr-icon" data-pr="account-open" aria-label="Account menu" aria-haspopup="menu" aria-expanded="false" title="Account" hidden>👤</button>`,
      accountMenu: `<div class="pr-menu" role="menu" data-pr="account-menu" hidden>${menuHtml()}</div>`,
      views: `<div class="pr-views" role="group" aria-label="View" data-pr="views" hidden>
          <button type="button" class="pr-tab" data-pr="view-turn" aria-pressed="true">Turn ${esc(model.turn)}</button>
          <button type="button" class="pr-tab" data-pr="view-week" aria-pressed="false">Last Turn \u00b7 Release week</button></div>`,
      bar: `<div class="pr-bar" data-pr="bar" role="status" hidden></div>`,
    },
    practice: false,
    lockAt: model.lockAt,
    lockLine: ({ week, locked, t }) => (week
      ? `Turn ${week.turn} locked ${etLabel(week.lockAt)}`
      : locked
        ? `Locked ${etLabel(model.lockAt)}`
        : `Locks ${etLabel(model.lockAt)} \u00b7 in ${countdown(model.lockAt - t)}`),
    coach,
    years: false,
    maxValue: Infinity,
    intro: {
      html: (env) => (stripOn(env)
        ? `<div class="pr-strip" data-pr="strip"><p>${esc(stripText(model.questions.length))} <a href="#turn=rules" data-pr="strip-rules">Rules ›</a></p>
      <a class="pr-warm" data-pr="agent-link" href="${esc(AGENT_LINK.href)}" target="_blank" rel="noopener">${esc(AGENT_LINK.text)}</a></div>`
        : ""),
      /** The Warm-up link joins the strip once the Scenario index is known to exist. */
      mount(body, env) {
        const strip = body.querySelector('[data-pr="strip"]');
        if (!strip) return;
        env.scenarios.index().then((index) => {
          if (!index?.some((s) => s.id === "warmup-2019") || !strip.isConnected || strip.querySelector('[data-pr="warmup"]')) return;
          strip.insertAdjacentHTML("beforeend", `<a class="pr-warm" data-pr="warmup" href="#scenario=warmup-2019">New to this? Warm-up 2019, 4 Questions, results instantly</a>`);
        });
      },
      sync(body, env) {
        if (!stripOn(env)) body.querySelector('[data-pr="strip"]')?.remove();
      },
    },
    savedLines: `<p class="pr-saved" data-pr="saved" hidden><span data-pr="saved-text"></span> <button type="button" class="pr-linkbtn" data-pr="edit-saved">Edit</button></p>
      <p class="pr-err" role="alert" data-pr="withdraw-error" hidden></p>`,
    withdrawButton: `<button type="button" class="pr-btn" data-pr="withdraw" title="Remove your saved Forecast. This Question then counts as Naive." hidden>Withdraw</button>`,
    review: { note: `<p class="pr-sub" data-pr="save-note">${esc(SAVE_NOTE)}</p>`, action: "" },
    remind,
  };
}
