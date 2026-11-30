// What a Scenario changes on the sheet, in one place. `scenarioMode` is the data the other screens read: a Scenario has no
// Lock, no account and no saved Forecasts, so its Review ends in Reveal and its first screen holds the brief.
// `createScenario` is what only a Scenario does: settle it on Reveal, show the results, replay, share the result card, and
// route every way in to Review or the results. It also holds the header's list of Scenarios, which the live Turn has too.
import { esc } from "../../format.js";
import { memoryStorage } from "../../storage.js";
import { createCoach } from "./coach.js";
import { etLabel } from "./data.js";
import { MAX_VALUE, SCENARIO_LABEL, listHtml, resultsHtml } from "./scenarios.js";
import { fileSlug, scenarioLink } from "./share.js";

const UNSCORABLE_TEXT = "These numbers can't be scored. Go back, change the one that is too large, and Reveal again.";

/** The mode of the sheet of one Scenario `scenario`, over its `model`. See turn-mode.js for the fields. */
export function scenarioMode(scenario, model) {
  return {
    label: `Scenario ${scenario.title}`,
    title: scenario.title,
    closeLabel: "Close the Scenario",
    chrome: { accountButton: "", accountMenu: "", views: "", bar: "" },
    practice: true,
    lockAt: Infinity,
    lockLine: () => `As it stood at the Lock, ${etLabel(model.lockAt, { year: true })}`,
    // A Scenario's help marks live and die with the sheet. The live Turn's first-visit help (its strip, Warm-up link
    // and marks) is the live Turn's: a Scenario never reads it or writes it.
    coach: createCoach({ storage: memoryStorage() }),
    years: true,
    maxValue: MAX_VALUE,
    intro: {
      html: () => `<div class="pr-strip" data-pr="brief"><p>${esc(scenario.brief)}</p></div>`,
      mount() {},
      sync() {},
    },
    savedLines: "",
    withdrawButton: "",
    review: {
      note: `<p class="pr-sub" data-pr="scenario-review">${esc(SCENARIO_LABEL)}. Reveal settles it on the first Prints and keeps your best and latest Points on this device. Nothing is sent anywhere.</p>
        <p class="pr-err" role="alert" data-pr="reveal-error" hidden>${esc(UNSCORABLE_TEXT)}</p>`,
      action: `<button type="button" class="pr-btn pr-primary" data-pr="reveal">Reveal</button>`,
    },
    remind: null,
  };
}

/**
 * `scenario` is the play of scenarios.js, or null on the live Turn's sheet. A pick of another Scenario, or a way back to the
 * live Turn, goes out through `onScenario(id)` and `onTurn()` (null when there is no live Turn).
 */
export function createScenario(env, scenario) {
  const { model, drafts, scenarios, share, onScenario, onTurn } = env;
  const st = { result: null, record: null, index: null, listOpen: false };

  function paintList() {
    const root = env.root;
    const panel = root?.querySelector('[data-pr="scenario-panel"]');
    if (!panel || !st.index) return;
    panel.hidden = !st.listOpen;
    root.querySelector('[data-pr="scenarios-toggle"]').setAttribute("aria-expanded", String(st.listOpen));
    if (!st.listOpen) return;
    const back = scenario && onTurn ? `<button type="button" class="pr-btn pr-turnback" data-pr="turn-open">← This week's Turn</button>` : "";
    panel.innerHTML = back + listHtml(st.index, scenarios.results, scenario?.id);
  }

  function reveal() {
    const result = scenario.settle((id) => drafts.get(id));
    if (!Number.isFinite(result.total) || !Number.isFinite(result.spreadTotal)) {
      env.body.querySelector('[data-pr="reveal-error"]').hidden = false;
      return;
    }
    st.result = result;
    st.record = scenarios.results.record(scenario.id, result.total);
    env.go({ kind: "results" }, { focus: true });
    paintList();
  }

  /** A replay starts blank. */
  function replay() {
    for (const x of model.questions) drafts.clear(x.id);
    st.result = null;
    st.record = null;
    env.go({ kind: "q", i: 0 }, { focus: true });
  }

  /** A Scenario's result card, stamped as practice. Its link opens the Scenario, never an /r/ path. */
  function shareResult(button) {
    if (!share || !scenario || !st.result) return;
    share.open({
      title: `${scenario.title} \u00b7 results`,
      link: scenarioLink(location.origin, scenario.id),
      fileName: `scenario-${fileSlug(scenario.id)}.png`,
      spec: (cards) => cards.scenarioCardSpec({ title: scenario.title, result: st.result }),
    }, button);
  }

  const warmup = (t, e) => {
    e.preventDefault();
    onScenario?.("warmup-2019");
  };

  return {
    /** Once revealed only the results (and Rules) show, and results need a Reveal first. */
    route(next) {
      if (!scenario) return next;
      if (st.result) return next.kind === "rules" ? next : { kind: "results" };
      return next.kind === "results" ? { kind: "review" } : next;
    },
    /** The Scenarios button joins the header of a new root once the index is known to exist. */
    mountList(root) {
      st.listOpen = false;
      scenarios.index().then((index) => {
        if (!index?.length || env.root !== root) return;
        st.index = index;
        root.querySelector('[data-pr="scenarios-toggle"]').hidden = false;
        paintList();
      });
    },
    results: {
      mount(body) {
        body.innerHTML = resultsHtml({ title: scenario.title, result: st.result, record: st.record, hasTurn: !!onTurn, share: !!share });
      },
      showQuestion(x) {
        env.root.querySelector(`[data-pr="result"][data-i="${x.index}"]`)?.scrollIntoView({ block: "nearest" });
      },
    },
    hooks: {
      reveal,
      replay,
      "share-scenario": shareResult,
      "scenarios-toggle": () => {
        st.listOpen = !st.listOpen;
        paintList();
      },
      "scenario-open": (t) => onScenario?.(t.dataset.id),
      "turn-open": () => onTurn?.(),
      warmup,
      "warmup-play": warmup,
    },
  };
}
