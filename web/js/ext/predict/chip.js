// The Turn chip in the top bar, as a state machine: hidden (no Turn has opened) -> open (counting down to the Lock)
// -> locked. `set` with a later Turn takes a locked chip back to open. The text is a pure function of the Turn, the
// clock and the count, so `chipText` is what the tests read.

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

/** Drafts and saved Forecasts count once per Question. */
export function chipText({ turn, lockAt, now, count, total }) {
  if (now >= lockAt) return `Turn ${turn} · locked`;
  return `Turn ${turn} · locks in ${countdown(lockAt - now)} · ${count}/${total}`;
}

/** The chip on a bar too narrow for the whole text: the countdown and the count, or just "locked". */
export function chipShort({ lockAt, now, count, total }) {
  return now >= lockAt ? "locked" : `${countdown(lockAt - now)} · ${count}/${total}`;
}

/** Milliseconds until the text next changes: on the hour above a day, the minute above an hour, then the second. */
export function nextTick(remaining) {
  const unit = remaining >= DAY ? HOUR : remaining >= HOUR ? MIN : 1000;
  return (remaining % unit || unit) + 5;
}

/**
 * `render(text, state)` draws the chip, `now()` is the clock in ms, and `timers` is {set, clear} (setTimeout and
 * clearTimeout by default, looked up at call time so a fake clock installed after import still drives them).
 */
export function createChip({ render, now = Date.now, timers = { set: (...a) => setTimeout(...a), clear: (id) => clearTimeout(id) } }) {
  let turn = null;
  let timer = 0;
  const chip = { state: "hidden", text: "", short: "" };

  function paint() {
    timers.clear(timer);
    timer = 0;
    const t = now();
    chip.state = t >= turn.lockAt ? "locked" : "open";
    chip.text = chipText({ ...turn, now: t });
    chip.short = chipShort({ ...turn, now: t });
    render(chip.text, chip.state, chip.short);
    if (chip.state === "open") timer = timers.set(paint, nextTick(turn.lockAt - t));
  }

  return {
    get state() { return chip.state; },
    get text() { return chip.text; },
    get short() { return chip.short; },
    /** Show a Turn: {turn, lockAt, count, total}. */
    set(next) {
      turn = next;
      paint();
    },
    setCount(count) {
      if (!turn || turn.count === count) return;
      turn = { ...turn, count };
      paint();
    },
    stop() {
      timers.clear(timer);
      timer = 0;
    },
  };
}
