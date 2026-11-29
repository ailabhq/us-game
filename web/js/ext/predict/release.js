// Release week while the page is open: which locked Turn is on show, its files, and what changes when a Print lands.
// The week is the open Turn once it has locked, and otherwise the Turn before it (current.json's `previous`). Its files
// load once, then scores, the League and changes are read again every minute until every Question has landed or gone
// Void, so a Print that arrives while the page is open reaches the sheet, the chip and the map without a reload.
// Each consumer is a "sink": `set(week, fresh)` takes the week model (or null when there is none) and the ids of the
// Questions that landed since the last model, which is how the map pops "+N pts" for a Print arriving, never for one
// that was already there when the page opened.
import { createPlace } from "./place.js";
import { buildWeek, createWeekData, landedIds } from "./week.js";

export const POLL_MS = 60_000;

const defaultTimers = { set: (...a) => setTimeout(...a), clear: (id) => clearTimeout(id) };

/** A week still has something to wait for: a Question the files hold no Print for, or the clock has not reached. */
const waiting = (week) => !week || week.questions.some((c) => c.status === "pending");

/**
 * `chip` is the Turn chip, `sinks` the consumers above. `makePlace(app, questions)` is the map side of a week's
 * Questions. The Turn it follows is the runtime's {model, sheet}.
 */
export function createRelease({ app, chip, sinks = [], data = createWeekData(), now = Date.now, timers = defaultTimers, pollMs = POLL_MS, makePlace = createPlace }) {
  let cur = null; // {t, previous, id, files, week, place}
  let timer = 0;
  let names = null;

  /** "Ohio" for "OH", from the map's own states. */
  function stateName(code) {
    names ??= new Map((app.w?.raw?.states ?? []).map((s) => [s.abbr, s.name]));
    return names.get(code) ?? code;
  }

  const idOf = (c) => (now() >= c.t.model.lockAt ? c.t.model.turn : c.previous ?? null);

  function publish(week, fresh = []) {
    cur?.t.sheet.setWeek(week, { weekPlace: cur.place ?? undefined, stateName });
    chip.setWeek(week && !week.summary.spectator ? { points: week.summary.points } : null);
    for (const sink of sinks) {
      try {
        sink.set(week, fresh);
      } catch (err) {
        console.warn("predict: a Release-week view failed", err);
      }
    }
  }

  function apply(c) {
    let week;
    try {
      week = buildWeek({ files: c.files, meId: c.t.sheet.session.player?.id ?? null, now: now(), stateName });
    } catch (err) {
      console.warn("predict: Release week did not read", err);
      c.files = null;
      c.week = null;
      c.shown = null;
      publish(null);
      return;
    }
    const landed = landedIds(week);
    const shown = { me: week.meId, landed: [...landed].sort().join("|"), files: [c.files.scores, c.files.league, c.files.changes] };
    // A poll that read the same files, for the same Player, with the same Prints landed, has nothing new to draw: redrawing the sheet every minute would drop what the visitor is doing in it.
    if (c.shown && c.shown.me === shown.me && c.shown.landed === shown.landed && c.shown.files.every((f, i) => f === shown.files[i])) return;
    const before = c.week ? landedIds(c.week) : null;
    const fresh = before ? [...landed].filter((id) => !before.has(id)) : [];
    c.shown = shown;
    c.week = week;
    if (c.placeTurn !== week.turn) {
      c.place = makePlace(app, week.questions.map((x) => x.q));
      c.placeTurn = week.turn;
    }
    publish(week, fresh);
  }

  function schedule() {
    timers.clear(timer);
    timer = 0;
    if (cur?.id && waiting(cur.week)) timer = timers.set(poll, pollMs);
  }

  async function poll() {
    timer = 0;
    const c = cur;
    if (!c?.id) return;
    const id = c.id;
    try {
      const files = c.files ? await data.refresh(c.files) : await data.load(id);
      if (cur !== c || c.id !== id) return;
      c.files = files;
      if (files) apply(c);
    } catch (err) {
      console.warn("predict: could not read Release week", err);
    }
    if (cur === c && c.id === id) schedule();
  }

  /** Point the week at the right Turn for the clock. Called when the Turn is followed and again at its Lock. */
  async function retarget() {
    const c = cur;
    if (!c) return;
    const id = idOf(c);
    if (id === c.id) return;
    c.id = id;
    c.files = null;
    c.week = null;
    c.shown = null;
    c.place = null;
    c.placeTurn = null;
    publish(null);
    if (id) {
      try {
        const files = await data.load(id);
        if (cur !== c || c.id !== id) return;
        c.files = files;
        if (files) apply(c);
      } catch (err) {
        console.warn("predict: could not read Release week", err);
      }
    }
    if (cur === c && c.id === id) schedule();
  }

  return {
    /** "Ohio" for "OH", from the map's own states, for a view that builds its own week (a path link). */
    stateName,
    /** Follow `t`, the runtime's open Turn, with `previous` the Turn before it. Resolves once its week has been read. */
    follow(t, previous) {
      timers.clear(timer);
      timer = 0;
      cur = { t, previous, id: null, files: null, week: null, place: null, placeTurn: null };
      return retarget();
    },
    retarget,
    /** The visitor signed in, registered or out: the same files read for a different Player. */
    refreshSession() {
      if (cur?.files) apply(cur);
    },
    /** The Question of the week that a map click lands on, or null. */
    questionAt: (ev) => cur?.place?.questionAt(ev) ?? null,
    get week() { return cur?.week ?? null; },
    stop() {
      timers.clear(timer);
      timer = 0;
      cur = null;
    },
  };
}
