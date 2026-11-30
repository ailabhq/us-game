// The Question screen: one Question with its chart and fields, the Draft the visitor holds, the saved Forecast they can
// edit or withdraw, and the first-visit help on the first Question. What a Scenario or the live Turn adds comes from the mode.
import { esc } from "../../format.js";
import { errorHtml, signInHref } from "./account.js";
import { NO_SESSION } from "./account-line.js";
import { createChart } from "./chart.js";
import { etLabel, formatValue, periodLabel, rangeText } from "./data.js";
import { createFields } from "./fields.js";
import { draftOfSaved } from "./save-bar.js";

const SKIPPED_TEXT = "Skipped. This Question counts as Naive. Click the chart to forecast it instead.";
const WITHDRAWN_TEXT = "Withdrawn. Your saved Forecast is removed and this Question counts as Naive. Click the chart to forecast it again before the Lock.";

export function createQuestion(env) {
  const { model, drafts, api, mode, place, visitor } = env;
  const { coach } = mode;
  const total = model.questions.length;
  const withdrawn = new Set();
  const withdrawErrors = new Map();
  let withdrawing = null;
  let entry = null;
  let index = null;
  let body = null;
  let chart = null;
  let fields = null;
  let markEl = null;

  const q = (i) => model.questions[i];

  /** Keep the Draft. `source` is where the edit came from: that view already shows it, the other follows. */
  function store(x, d, source) {
    if (d === null) drafts.clear(x.id);
    else if (!drafts.set(x.id, d)) return;
    else coach.noteDraft();
    visitor.refused.delete(x.id);
    withdrawn.delete(x.id);
    if (source !== "chart") chart?.update(d);
    if (source !== "fields") fields?.refresh();
    env.sync();
    renderMark();
  }

  /** The coach mark to show on Question 1, one at a time. */
  function renderMark() {
    markEl?.remove();
    markEl = null;
    if (index !== 0) return;
    const mark = coach.nextMark();
    if (!mark || (mark.anchor === "skip" && visitor.saved.has(q(0).id))) return;
    markEl = document.createElement("div");
    markEl.className = `pr-coach pr-coach-${mark.anchor}`;
    markEl.dataset.pr = "coach";
    markEl.dataset.mark = mark.id;
    markEl.setAttribute("role", "note");
    markEl.innerHTML = `<span>${esc(mark.text)}</span><button type="button" data-pr="coach-dismiss" aria-label="Dismiss this tip">×</button>`;
    if (mark.anchor === "skip") body.appendChild(markEl);
    else body.querySelector(".pr-chartwrap").prepend(markEl);
  }

  /** Withdraw the saved Forecast on `x`. The Question reads as skipped only once the Worker has answered ok. */
  async function withdraw(x) {
    if (withdrawing || env.locked() || !visitor.saved.has(x.id)) return;
    withdrawing = x.id;
    withdrawErrors.delete(x.id);
    env.sync();
    const res = await api.deleteForecast(x.id);
    withdrawing = null;
    if (res.ok) {
      visitor.saved.delete(x.id);
      drafts.skip(x.id);
      withdrawn.add(x.id);
      coach.dismiss("skip");
    } else {
      withdrawErrors.set(x.id, res.error);
      if (res.error === "no_session") visitor.session = NO_SESSION;
    }
    env.changed();
    env.redraw();
  }

  const step = (d) => {
    const i = env.screen().i + d;
    if (i >= 0 && i < total) env.go({ kind: "q", i }, { focus: true });
  };
  const forward = () => (env.screen().i === total - 1 ? env.go({ kind: "review" }, { focus: true }) : step(1));

  return {
    bar: true,
    /** The sheet was opened on Question `i` by a link: it shows the first-visit help too, as Question 1 does. */
    enter(i) {
      entry = i;
    },
    mount(host, s) {
      body = host;
      index = s.i;
      withdrawErrors.clear();
      const i = s.i;
      const x = q(i);
      const adj = x.series.adjustment === "NSA" ? "not seasonally adjusted" : "seasonally adjusted";
      body.innerHTML = `${i === 0 || i === entry ? mode.intro.html(env) : ""}
      <h2 class="pr-q" data-pr="question" tabindex="-1">${esc(x.title)}, ${esc(periodLabel(x.period))}?</h2>
      <p class="pr-sub">First Release ${esc(etLabel(x.release.at, { year: mode.years }))} · ${esc(x.series.unit)}, ${adj}, ${esc(x.series.cadence)}</p>
      ${x.notes.map((n) => `<p class="pr-note" data-pr="note-${n.kind}">${esc(n.text)}</p>`).join("")}
      <div class="pr-chartwrap" data-pr="chartwrap"></div>
      <p class="pr-legend"><span class="pr-key pr-key-naive"></span>Naive <b>${formatValue(x.naive.value, x.series.decimals)}</b>
        <span class="pr-key pr-key-spread"></span>Spread <b>${formatValue(x.spread.low, x.series.decimals)} to ${formatValue(x.spread.high, x.series.decimals)}</b></p>
      <div class="pr-fieldswrap"></div>
      <p class="pr-skipped" data-pr="skipped" hidden>${esc(SKIPPED_TEXT)}</p>
      ${mode.savedLines}
      <nav class="pr-nav">
        <button type="button" class="pr-btn" data-pr="back"${i === 0 ? " disabled" : ""}>← Back</button>
        <button type="button" class="pr-btn" data-pr="skip">Skip</button>
        ${mode.withdrawButton}
        <button type="button" class="pr-btn pr-primary" data-pr="next">${i === total - 1 ? "Review →" : "Next →"}</button>
      </nav>`;
      const draft = drafts.get(x.id);
      chart = createChart({ host: body.querySelector(".pr-chartwrap"), q: x, draft, onDraft: (d) => store(x, d, "chart") });
      fields = createFields({
        host: body.querySelector(".pr-fieldswrap"), q: x, read: () => drafts.get(x.id), onChange: (d) => store(x, d, "fields"),
        max: mode.maxValue,
      });
      env.sync();
      renderMark();
      mode.intro.mount(body, env);
    },
    /** The parts of a Question screen that follow the Draft: skip notice, saved line, withdraw, strip. */
    sync() {
      const x = q(env.screen().i);
      const skipped = body.querySelector('[data-pr="skipped"]');
      if (skipped) {
        skipped.hidden = !drafts.isSkipped(x.id) || !!drafts.get(x.id) || visitor.saved.has(x.id);
        skipped.textContent = withdrawn.has(x.id) ? WITHDRAWN_TEXT : SKIPPED_TEXT;
      }
      const saved = body.querySelector('[data-pr="saved"]');
      const f = visitor.saved.get(x.id);
      if (saved) {
        saved.hidden = !f;
        if (f) {
          saved.querySelector('[data-pr="saved-text"]').textContent = `Saved: ${rangeText(f, x.series.decimals)} · v${f.version} · receipt ${String(f.receipt).slice(0, 4)}…`;
          saved.querySelector('[data-pr="edit-saved"]').hidden = !!drafts.get(x.id) || env.locked();
        }
      }
      body.querySelector('[data-pr="skip"]').hidden = !!f;
      const withdrawButton = body.querySelector('[data-pr="withdraw"]');
      if (withdrawButton) {
        const busy = withdrawing === x.id;
        withdrawButton.hidden = !f || env.locked();
        withdrawButton.disabled = busy;
        withdrawButton.textContent = busy ? "Withdrawing…" : "Withdraw";
      }
      const failure = body.querySelector('[data-pr="withdraw-error"]');
      if (failure) {
        const code = f ? withdrawErrors.get(x.id) : undefined;
        failure.hidden = !code;
        failure.innerHTML = code ? `Not withdrawn. ${errorHtml(code, "withdraw", signInHref(api))}` : "";
      }
      mode.intro.sync(body, env);
    },
    leave() {
      if (index === 0 && markEl) coach.dismiss(markEl.dataset.mark);
      chart?.destroy();
      chart = null;
      fields = null;
      markEl = null;
    },
    /** The sheet closed, or another view took its dock. */
    close() {
      chart?.destroy();
      chart = null;
      entry = null;
    },
    settled(s) {
      place.frame(q(s.i));
    },
    /** Left and right move between Questions. */
    arrow: step,
    hooks: {
      "strip-rules": (t, e) => {
        e.preventDefault();
        env.go({ kind: "rules" }, { focus: true });
      },
      "coach-dismiss": () => {
        coach.dismiss(markEl.dataset.mark);
        renderMark();
      },
      "edit-saved": () => {
        const x = q(env.screen().i);
        const f = visitor.saved.get(x.id);
        if (f) store(x, draftOfSaved(f), "edit");
      },
      back: () => step(-1),
      withdraw: () => void withdraw(q(env.screen().i)),
      skip: () => {
        const x = q(env.screen().i);
        withdrawn.delete(x.id);
        drafts.skip(x.id);
        coach.dismiss("skip");
        forward();
      },
      next: forward,
    },
  };
}
