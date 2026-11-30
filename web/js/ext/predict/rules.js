// The Rules screen: what a visitor needs to play, in the sheet (#20 point 5). It ends with the Columbus example from #10,
// a Forecast that caught the Print and still lost 24 points. The example's numbers come from scoring.js, the one place
// the scoring rule is written in the browser.
import { AGENT_LINK } from "./coach.js";
import { remindLineHtml } from "./remind.js";
import { pointsNumber } from "./results.js";
import { pointForecast, forecast, settle } from "./scoring.js";

/** Columbus, unemployment rate: Naive and the Print are both 3.5, and the range 3.2 to 3.8 is wide for Naive's 0.167 miss. */
export function columbusExample() {
  const print = 3.5;
  const naive = pointForecast(print);
  const mine = forecast(3.2, 3.5, 3.8);
  const scale = 1 / 6;
  const result = settle(mine, naive, print, scale);
  return { naive, mine, print, scale, myScore: result.score, naiveScore: result.scoreNaive, points: Math.round(result.points) };
}

const SECTIONS = [
  ["Forecast", "For each Question, give a low, a median and a high. Together they are your 80% range for the Print, in the Print's own units. Only your last saved version before Lock counts."],
  ["Lock", "Monday 00:00 ET. After it a Question takes no more Forecasts, every Forecast on it is public, and any Draft you did not save is discarded."],
  ["First Print", "The first value a Release publishes for the Series and period settles the Question. Later revisions do not count."],
  ["Score", "How far you were from the Print, counting both your miss and the width of your range. Lower is better. A Forecast whose low, median and high are equal scores its plain miss."],
  ["Points", "How much lower your Score was than Naive's, scaled by Naive's usual miss on that Series, so Series in different units compare. Copying Naive earns zero. Skipping a Question counts as copying Naive."],
  ["Naive and Spread", "Naive is the latest published value, plus last year's change over the same stretch when the Series is not seasonally adjusted. Spread takes Naive's value as its median and an 80% range from Naive's misses over the last 36 printed periods. Naive and Spread never go below 0 for a Series that can't go negative, which is every Series today. Both are in the League."],
  ["Void", "If a Print is cancelled, suppressed or discontinued, the Question is Void. It scores nothing for anyone."],
  ["Standing and Titles", "Standing is your total Points divided by the Questions you settled or skipped, or by 30 if that number is smaller. Under 30 you are provisional. Your Title follows from your Standing: Settler while provisional, then Chieftain below Naive, Warlord between Naive and Spread, Prince above Spread, and King, Emperor, Immortal and Deity for the top of the League."],
  ["Players", "One person, one human Player. Any tools allowed; you decide. An Agent is a program that plays as its own Player. Its owner promises that no human edits its Forecasts, and an owner runs at most 3 active Agents."],
];

const fixed = (n) => n.toFixed(3);

/** Fill `host` with the Rules. `onBack()` returns to the Question the visitor came from. */
export function renderRules(host, { onBack }) {
  const ex = columbusExample();
  const root = document.createElement("section");
  root.className = "pr-rules";
  root.dataset.pr = "rules";

  const back = document.createElement("button");
  back.type = "button";
  back.className = "pr-btn";
  back.dataset.pr = "rules-back";
  back.textContent = "← Back";
  back.addEventListener("click", onBack);
  root.appendChild(back);

  const h = document.createElement("h2");
  h.textContent = "Rules";
  root.appendChild(h);

  const dl = document.createElement("dl");
  for (const [term, text] of SECTIONS) {
    const dt = document.createElement("dt");
    dt.textContent = term;
    const dd = document.createElement("dd");
    dd.textContent = text;
    dl.append(dt, dd);
  }
  root.appendChild(dl);

  const example = document.createElement("div");
  example.className = "pr-example";
  example.dataset.pr = "columbus";
  const { naive, mine, print } = ex;
  const pts = pointsNumber(ex.points);
  example.innerHTML = `<h3>Caught it, still ${pts}</h3>
    <p>Columbus, unemployment rate. Naive says ${naive.median.toFixed(1)}% and the Print is ${print.toFixed(1)}%.
    You forecast ${mine.low.toFixed(1)} / ${mine.median.toFixed(1)} / ${mine.high.toFixed(1)}: the median is exact and the range caught the Print.</p>
    <p>Your Score is ${fixed(ex.myScore)} pp, because the width of your range counts. Naive's is ${fixed(ex.naiveScore)} pp.
    With Naive's usual miss on this Series at ${fixed(ex.scale)} pp, your Points are 100 × (${fixed(ex.naiveScore)} − ${fixed(ex.myScore)}) ÷ ${fixed(ex.scale)} = <b>${pts}</b>.
    When Naive is exact, any range costs its width. Narrow the range when you are sure.</p>`;
  root.appendChild(example);

  const bring = document.createElement("p");
  const link = document.createElement("a");
  link.href = AGENT_LINK.href;
  link.target = "_blank";
  link.rel = "noopener";
  link.dataset.pr = "agent-link";
  link.textContent = AGENT_LINK.text;
  bring.appendChild(link);
  root.appendChild(bring);

  const remind = document.createElement("div");
  remind.className = "pr-remind-rules";
  remind.dataset.pr = "remind-rules";
  remind.innerHTML = remindLineHtml(globalThis.location?.origin);
  root.appendChild(remind);

  host.appendChild(root);
  return root;
}

/** The Rules as a screen of the sheet. Back goes to the screen the visitor came from. */
export function createRules(env) {
  let from = null;
  return {
    mount(body, s, prev) {
      if (prev.kind !== "rules") from = prev;
      renderRules(body, { onBack: () => env.go(from ?? { kind: "q", i: 0 }, { focus: true }) });
    },
  };
}
