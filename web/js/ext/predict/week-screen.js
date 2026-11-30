// Release week on the Turn sheet: the Turn that just locked, or one a link pinned. This owns the week the sheet shows, the
// map side of its Questions, and the card a link asked for. The timeline itself is timeline.js.
import { esc } from "../../format.js";
import { fileSlug, resultLink } from "./share.js";
import { mountTimeline } from "./timeline.js";

/**
 * `week` of the sheet is the model of week.js, or null when the Turn has none; `weekPlace` is the map side of its
 * Questions and `stateName` names a state. `onUnpin()` runs when the visitor leaves a pinned week.
 */
export function createWeek(env, { onUnpin }) {
  const { share, place } = env;
  const w = { week: null, place: null, stateName: (s) => s, pinned: null, want: null, timeline: null };
  /** The Release week on screen: a pinned one (a link to another Turn or Player), else the one the Turn follows. */
  const shown = () => w.pinned?.week ?? w.week;
  const placeOf = () => (w.pinned ? w.pinned.weekPlace : w.place);

  /** The visitor left the pinned Release week (or closed the sheet): its places go from the map and the runtime is told. */
  function unpin() {
    if (!w.pinned) return;
    const { weekPlace } = w.pinned;
    w.pinned = null;
    weekPlace?.hide();
    onUnpin?.();
  }

  /**
   * The card a link or a map click asked for, {id, expand}, while the week was still loading. It is shown once, by the first
   * draw of the timeline (after the scroll of `go`, which would undo it), and it is dropped when the visitor leaves the week.
   */
  function applyWant() {
    const want = w.want;
    if (!want || !w.timeline) return;
    w.want = null;
    if (shown()?.questions.some((c) => c.q.id === want.id)) w.timeline.reveal(want.id, { expand: want.expand });
  }

  /** The link and the card a Share button of the timeline stands for: {turn, player, question}, player null for a /t/ link. */
  function shareWeek(t, button) {
    const week = shown();
    if (!share || !week) return;
    const c = t.question ? week.questions.find((x) => x.q.id === t.question) : null;
    share.open({
      title: c ? `Question card \u00b7 ${c.q.title}` : `Turn card \u00b7 ${week.turn}`,
      link: resultLink(location.origin, t),
      fileName: c ? `question-${fileSlug(t.question)}.png` : `turn-${week.turn}.png`,
      spec: (cards) => (c ? cards.questionCardSpec(week, t.question, t.player) : cards.turnCardSpec(week, t.player)),
    }, button);
  }

  return {
    shown,
    /** The Release week of the Turn itself, not a pinned one. */
    get own() { return w.week; },
    screen: {
      survivesLock: true,
      /**
       * Release week for the visitor the session says they are. Until the session has answered, the week is built for nobody,
       * and a signed-in Player would read the spectator text for as long as it takes, so the screen says it is loading.
       */
      mount(body) {
        if (!env.visitor.known) {
          w.timeline = null;
          body.innerHTML = `<section class="pr-week" data-pr="week-loading" aria-busy="true">
        <h2 class="pr-q" tabindex="-1">Release week \u00b7 Turn ${esc(shown().turn)}</h2>
        <p class="pr-sub" role="status">Loading your Release week\u2026</p>
      </section>`;
          return;
        }
        const pinned = w.pinned;
        w.timeline = mountTimeline({
          body, week: shown(), place: placeOf(), stateName: w.stateName, canPlay: !env.locked(), scroller: env.dock ?? body,
          onPlay: () => env.go({ kind: "q", i: 0 }, { focus: true }),
          onShare: share ? shareWeek : undefined,
          playTurn: pinned?.playTurn ?? null,
        });
      },
      leave() {
        w.timeline?.destroy();
        w.timeline = null;
      },
      settled: applyWant,
    },
    /** The visitor left the week, or closed the sheet: a pinned week goes and so does a card nobody has shown yet. */
    release() {
      w.want = null;
      unpin();
    },
    /** The map shows the places of the Turn on the screen: Release week has its own. */
    showPlaces(kind) {
      const [on, off] = kind === "week" && placeOf() ? [placeOf(), place] : [place, placeOf()];
      off?.hide();
      on.show();
    },
    hidePlace() {
      w.place?.hide();
    },
    /** Release week arrived or changed: `week` is the model of week.js, or null when the Turn has none. A Turn that has locked shows it at once. */
    set(week, { weekPlace, stateName } = {}) {
      w.week = week;
      if (weekPlace) w.place = weekPlace;
      if (stateName && !w.pinned) w.stateName = stateName;
      if (!env.isOpen()) return;
      if (w.pinned) {
        env.refresh();
        return;
      }
      const kind = env.screen().kind;
      if (kind === "week" && week && w.timeline) w.timeline.update(week);
      else if ((kind === "week" && !week) || (kind === "locked" && week)) env.go(kind === "week" ? { kind: "q", i: 0 } : { kind: "week" });
      else env.refresh();
    },
    /**
     * Show a Release week the sheet does not follow: a link to an older Turn, or to another Player's results. `pinned` is
     * {week, weekPlace, stateName, playTurn, expand}: the week model, its places on the map, how it names a state, the open
     * Turn the Play button goes to, and a Question to open. The week stays until the visitor leaves it, and then
     * `onUnpin()` runs. Pinning a newer model of the same week redraws it in place.
     */
    pin(pinned) {
      if (w.pinned && w.pinned.weekPlace !== pinned.weekPlace) w.pinned.weekPlace?.hide();
      w.pinned = pinned;
      w.stateName = pinned.stateName ?? w.stateName;
      if (pinned.expand) w.want = { id: pinned.expand, expand: true };
      if (!env.isOpen()) return;
      if (env.screen().kind === "week" && w.timeline) {
        w.timeline.update(pinned.week);
        env.refresh();
        applyWant();
      } else env.go({ kind: "week" });
    },
    /**
     * Scroll the Release-week card of a Question into view and mark it, as a click on its place on the map does. While the week
     * still reads "Loading your Release week" the request waits for the first draw of the timeline.
     */
    reveal(id, { expand = false } = {}) {
      if (!env.isOpen() || env.screen().kind !== "week") return;
      w.want = { id, expand };
      applyWant();
    },
  };
}
