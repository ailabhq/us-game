// Path links (#21): the app boots on `/t/<turn>`, `/t/<turn>/<question>`, `/r/<player>/<turn>` and
// `/r/<player>/<turn>/<question>`. The Worker serves index.html for these paths (worker/src/pages.js), and this module
// decides which view a route names (the grammar itself is link.js).
//
// Where a link lands depends on the Lock:
//   /t/<turn>              before Lock: the Turn sheet on the open Turn.  After Lock: the Release-week timeline of that Turn.
//   /t/<turn>/<q>          before Lock: the sheet on that Question.       After Lock: that Question's card, expanded.
//   /r/<player>/<turn>[/<q>]  after Lock only: the timeline with that Player's results. Before Lock it does not exist.
// A link before the Lock carries no values and no sign of whether its sharer forecast.

import { parseRoute } from "./link.js";
import { POLL_MS } from "./release.js";
import { buildWeek } from "./week.js";

/**
 * What a route asks of the app, given the open Turn: {open, lockAt, now, questionIds}. One of
 *   {view: "turn", index}  the open Turn's sheet, on Question `index` (null for the first screen the visitor lands on)
 *   {view: "week", turn, player, question}  a locked Turn's timeline, for `player` (null: the visitor), on `question`
 *   {view: "none"}  the route names nothing: a Turn that has not opened, `/r/` before its Lock
 */
export function planRoute(route, { open, lockAt, now, questionIds }) {
  if (route.turn > open) return { view: "none" };
  const locked = route.turn < open || now >= lockAt;
  if (!locked) {
    if (route.kind === "r") return { view: "none" };
    const index = route.question === null ? -1 : questionIds.indexOf(route.question);
    return { view: "turn", index: index < 0 ? null : index };
  }
  return { view: "week", turn: route.turn, player: route.player, question: route.question };
}

/** The address bar back to the map's own: the visitor has left the view the link named. */
export function leaveRoute(win = globalThis) {
  if (!parseRoute(win.location?.pathname)) return;
  try {
    win.history.replaceState(win.history.state, "", `/${win.location.search ?? ""}${win.location.hash ?? ""}`);
  } catch {
    /* a sandbox that forbids history writes: the address keeps the link's path */
  }
}

const defaultTimers = { set: (...a) => setTimeout(...a), clear: (id) => clearTimeout(id) };

/**
 * The Release week a link names when it is not the one the sheet follows: an older Turn, or another Player's results.
 * `show({turn, player, question})` reads the Turn's files, builds the week for `player` (null: the visitor, if they
 * forecast) and hands it to `sheet.pinWeek`. It resolves false when the Turn has no files to show. The week is rebuilt
 * when the session arrives (`refreshSession`, which decides whether the Player is the visitor) and read again every
 * minute while a Print is still due. `stop()` lets go, when the visitor leaves the view.
 */
export function createSharedWeek({ data, sheet, makePlace, stateName, playTurn, now = Date.now, timers = defaultTimers, pollMs = POLL_MS }) {
  let cur = null; // {turn, player, question, files, week, place}
  let timer = 0;

  function publish(first) {
    const viewer = sheet.session.player?.id ?? null;
    const subject = cur.player ?? viewer;
    let week;
    try {
      week = buildWeek({ files: cur.files, meId: subject, self: subject === viewer, now: now(), stateName });
    } catch (err) {
      console.warn("predict: the linked Release week did not read", err);
      return false;
    }
    cur.place ??= makePlace(week.questions.map((c) => c.q));
    cur.week = week;
    sheet.pinWeek({ week, weekPlace: cur.place, stateName, playTurn, expand: first ? cur.question : null });
    return true;
  }

  function schedule() {
    timers.clear(timer);
    timer = 0;
    if (cur?.week?.questions.some((c) => c.status === "pending")) timer = timers.set(poll, pollMs);
  }

  async function poll() {
    timer = 0;
    const held = cur;
    if (!held) return;
    try {
      const files = await data.refresh(held.files);
      if (cur !== held) return;
      if (files !== held.files) {
        held.files = files;
        publish(false);
      }
    } catch (err) {
      console.warn("predict: could not read the linked Release week", err);
    }
    if (cur === held) schedule();
  }

  function stop() {
    timers.clear(timer);
    timer = 0;
    cur = null;
  }

  return {
    async show({ turn, player, question }) {
      stop();
      const mine = { turn, player, question, files: null, week: null, place: null };
      cur = mine;
      let files = null;
      try {
        files = await data.load(turn);
      } catch (err) {
        console.warn("predict: could not read the linked Release week", err); // a failing read is a week with no files: the visitor lands on the map
      }
      if (cur !== mine) return false;
      if (!files) {
        cur = null;
        return false;
      }
      mine.files = files;
      if (!publish(true)) {
        cur = null;
        return false;
      }
      schedule();
      return true;
    },
    refreshSession() {
      if (cur?.week) publish(false);
    },
    /** The Question of the pinned week that a map click lands on, or null. */
    questionAt: (ev) => cur?.place?.questionAt(ev) ?? null,
    stop,
  };
}
