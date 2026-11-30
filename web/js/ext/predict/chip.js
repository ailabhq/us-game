// The Turn chip in the top bar, as a state machine: hidden (no Turn has opened) -> open (counting down to the Lock)
// -> locked. `set` with a later Turn takes a locked chip back to open. A Player with a Forecast in the locked Turn sees
// "week" instead of either, their Release-week Points (#15, #20 point 7); everyone else keeps the open Turn's countdown.
// The text is a pure function of the Turn, the clock, the counts and the week, so `chipText` is what the tests read.
import { pointsText } from "./results.js";

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** "2d 4h", "4h 12m", "12m 30s" or "30s", rounded down. */
export function countdown(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s % 60}s`;
  return `${s % 60}s`;
}

/**
 * The one place that counts the Turn's Drafts and saved Forecasts, for the chip and the save bar alike. The two are
 * counted apart and a Question can be in both: a saved Forecast stays on the site, and is what scores at the Lock, until a
 * save replaces it, so a Draft over it adds a Draft and leaves the saved count alone.
 */
export function questionCounts(model, drafts, saved) {
  const drafted = new Set(drafts.ids());
  const counts = { drafts: 0, saved: 0 };
  for (const q of model.questions) {
    if (drafted.has(q.id)) counts.drafts++;
    if (saved.has(q.id)) counts.saved++;
  }
  return counts;
}

/** "0 saved", "1 draft · 0 saved", "8 drafts · 2 saved", "10 saved": Drafts are left out at 0. */
function countsText({ drafts, saved }) {
  const savedText = `${saved} saved`;
  if (!drafts) return savedText;
  return `${drafts} ${drafts === 1 ? "draft" : "drafts"} \u00b7 ${savedText}`;
}

/**
 * `drafts` and `saved` count Questions that hold a Draft, and Questions that hold a saved Forecast (`questionCounts`). `week` is {points}
 * for a Player with a Forecast in the locked Turn, and then the chip reads "Release week · +312 pts" in place of the Turn.
 */
export function chipText({ turn, lockAt, now, drafts, saved, week }) {
  if (week) return `Release week \u00b7 ${pointsText(week.points)}`;
  if (now >= lockAt) return `Turn ${turn} \u00b7 locked`;
  return `Turn ${turn} \u00b7 locks in ${countdown(lockAt - now)} \u00b7 ${countsText({ drafts, saved })}`;
}

/** The chip on a bar too narrow for the whole text: "Week · +312 pts", the counts alone (the sheet carries the countdown), or just "locked". */
export function chipShort({ lockAt, now, drafts, saved, week }) {
  if (week) return `Week \u00b7 ${pointsText(week.points)}`;
  return now >= lockAt ? "locked" : countsText({ drafts, saved });
}

/** Milliseconds until the text next changes: on the hour above a day, the minute above an hour, then the second. */
export function nextTick(remaining) {
  const unit = remaining >= DAY ? HOUR : remaining >= HOUR ? MIN : 1000;
  return (remaining % unit || unit) + 5;
}

/**
 * `render(text, state, short, locked)` draws the chip, where `locked` says the Turn the chip counts down for has locked
 * whatever the state is. `now()` is the clock in ms, and `timers` is {set, clear} (setTimeout and clearTimeout by
 * default, looked up at call time so a fake clock installed after import still drives them).
 */
export function createChip({ render, now = Date.now, timers = { set: (...a) => setTimeout(...a), clear: (id) => clearTimeout(id) } }) {
  let turn = null;
  let timer = 0;
  const chip = { state: "hidden", text: "", short: "" };

  function paint() {
    timers.clear(timer);
    timer = 0;
    const t = now();
    const locked = t >= turn.lockAt;
    chip.state = turn.week ? "week" : locked ? "locked" : "open";
    chip.text = chipText({ ...turn, now: t });
    chip.short = chipShort({ ...turn, now: t });
    render(chip.text, chip.state, chip.short, locked);
    if (!locked) timer = timers.set(paint, nextTick(turn.lockAt - t));
  }

  return {
    get state() { return chip.state; },
    get text() { return chip.text; },
    get short() { return chip.short; },
    /** Show a Turn: {turn, lockAt, drafts, saved, week}, where `week` is {points} or null. */
    set(next) {
      turn = next;
      paint();
    },
    setCounts({ drafts, saved }) {
      if (!turn || (turn.drafts === drafts && turn.saved === saved)) return;
      turn = { ...turn, drafts, saved };
      paint();
    },
    /** The Points of the viewer's Release week changed, or the viewer has none: {points} or null. */
    setWeek(week) {
      if (!turn || (turn.week?.points ?? null) === (week?.points ?? null)) return;
      turn = { ...turn, week };
      paint();
    },
    stop() {
      timers.clear(timer);
      timer = 0;
    },
  };
}
