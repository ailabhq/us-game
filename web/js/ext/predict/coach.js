// First-visit help (#20 point 5): a strip above Question 1 and three coach marks on its chart, each shown once per
// device. The strip is dismissed for good by the first Draft. The marks go one at a time, in order, and the first
// goes with the first Draft too.

const KEY = "predict:coach";

export const MARKS = [
  { id: "click", text: "click: median · drag: 80% range", anchor: "chart" },
  { id: "baselines", text: "dot = Naive, band = Spread", anchor: "chart" },
  { id: "skip", text: "skip = counts as Naive (0 pts)", anchor: "skip" },
];

export const stripText = (count) =>
  `Forecast ${count} real U.S. numbers before Monday 00:00 ET. A range that catches the Print without being wider than needed beats Naive → Points.`;

/** The way in for a builder with an Agent (#20 point 9), from the strip and from Rules. agents.md is served from this origin. */
export const AGENT_LINK = { href: "/agents.md", text: "Bring an Agent → agents.md" };

export function createCoach({ storage }) {
  let state = { strip: false, marks: [] };
  try {
    const saved = JSON.parse(storage.getItem(KEY) ?? "null");
    if (saved) state = { strip: saved.strip === true, marks: Array.isArray(saved.marks) ? saved.marks : [] };
  } catch {
    /* unreadable: the help shows again */
  }
  const save = () => {
    try {
      storage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* private mode: it shows again next visit */
    }
  };
  const dismiss = (id) => {
    if (!state.marks.includes(id)) {
      state = { ...state, marks: [...state.marks, id] };
      save();
    }
  };
  return {
    /** The strip shows until the first Draft, and never to a Player who has saved a Forecast, on any device. */
    stripVisible: (hasSavedForecast = false) => !state.strip && !hasSavedForecast,
    /** The visitor drafted: the strip is done and so is the first coach mark. */
    noteDraft() {
      if (!state.strip) {
        state = { ...state, strip: true };
        save();
      }
      dismiss("click");
    },
    /** The mark to show now, the first not yet dismissed, or null. */
    nextMark: () => MARKS.find((m) => !state.marks.includes(m.id)) ?? null,
    dismiss,
  };
}
