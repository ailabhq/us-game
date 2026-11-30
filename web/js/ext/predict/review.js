// The Review screen: every Question with what the visitor holds on it, before they save (or, in a Scenario, reveal).
import { esc } from "../../format.js";
import { errorText } from "./account.js";
import { periodLabel, rangeText } from "./data.js";
import { remindOfferHtml } from "./remind.js";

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

/**
 * The Review screen. What ends it comes from the mode: `mode.review.note` is the line under the rows, `mode.review.action`
 * the button beside Back, and `mode.remind` the reminder offer that follows a first save, shown on Review until the
 * visitor leaves it, saves again or dismisses it.
 */
export function createReview(env) {
  const { model, drafts, mode, visitor } = env;
  let offer = false;

  return {
    bar: true,
    mount(body) {
      if (mode.remind?.show()) offer = true;
      const rows = model.questions.map((x, i) => {
        const draft = drafts.get(x.id);
        const error = draft && visitor.refused.has(x.id) ? errorText(visitor.refused.get(x.id), "forecast") : undefined;
        const value = reviewValue({ draft, skipped: drafts.isSkipped(x.id), saved: visitor.saved.get(x.id), decimals: x.series.decimals, error });
        return reviewRowHtml(x, i, error ? "error" : env.draftState(x.id), value);
      });
      const { drafts: nDraft, saved: nSaved } = env.counts();
      const nSkip = model.questions.filter((x) => drafts.isSkipped(x.id) && !visitor.saved.has(x.id)).length;
      body.innerHTML = `<section class="pr-review" data-pr="review">
        <h2 class="pr-q" tabindex="-1">Review</h2>
        <p class="pr-sub">${nDraft} Draft${nDraft === 1 ? "" : "s"}${nSaved ? ` · ${nSaved} saved` : ""} · ${nSkip} skipped. Anything not answered counts as Naive.</p>
        <ol class="pr-rows">${rows.join("")}</ol>
        ${mode.review.note}
        ${offer ? remindOfferHtml(location.origin) : ""}
        <nav class="pr-nav"><button type="button" class="pr-btn" data-pr="back">← Back</button>${mode.review.action}</nav>
      </section>`;
    },
    leave(next) {
      if (next.kind !== "review") offer = false;
    },
    dismissOffer() {
      offer = false;
    },
    hooks: {
      back: () => env.go({ kind: "q", i: model.questions.length - 1 }, { focus: true }),
      "remind-dismiss": () => {
        offer = false;
        env.go(env.screen());
      },
    },
  };
}
