// The two screens that stand in for the Questions: the refusal of a sign-in, and a Turn that has locked.
import { esc } from "../../format.js";
import { refusalHtml } from "./account.js";
import { etLabel, periodLabel } from "./data.js";
import { reviewRowHtml, reviewValue } from "./review.js";

/** The refusal screen, with the Drafts marked "not saved". The Warm-up button joins once its index is known. */
export function createRefusal(env) {
  const { model, drafts, scenarios } = env;
  return {
    survivesLock: true,
    mount(body, screen) {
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
        if (index?.some((s) => s.id === "warmup-2019") && env.screen() === screen && body.isConnected) paint(true);
      });
    },
  };
}

export function createLocked({ model }) {
  return {
    mount(body) {
      body.innerHTML = `<section class="pr-locked" data-pr="locked">
        <h2 class="pr-q" tabindex="-1">Turn ${esc(model.turn)} is locked</h2>
        <p class="pr-sub">It locked ${esc(etLabel(model.lockAt))}. Forecasts on it are closed, and a Draft that was not saved is gone.</p>
        <ol class="pr-rows">${model.questions.map((x, i) => `<li class="pr-row" data-state="none"><span class="n">${i + 1}</span><span class="t">${esc(x.label)}<small>${esc(x.placeName)}, ${esc(periodLabel(x.period))}</small></span></li>`).join("")}</ol>
      </section>`;
    },
  };
}
