// The map side of the Turn sheet: every Question's place stays highlighted, the shown Question's place is framed,
// and a click on a Turn place names its Question.
const COLOR = "#ffe08a";
const FRAME = { padLeft: 60, padRight: 60, padTop: 70, padBottom: 90, maxScale: 2.2 };

/** The index of a state Question's state in the map's world, or -1 when the map does not have it. */
export const stateIndex = (app, { id, state }) => app.w.raw.states.findIndex((s) => s.fips === id || s.abbr === state);

/** Where a Question's place is on the map: a metro's footprint or a whole state, or null when it is not drawn. */
function resolve(app, q) {
  const { kind, id } = q.place;
  if (kind === "state") {
    const idx = stateIndex(app, q.place);
    return idx < 0 ? null : { kind, idx, cells: new Set(), states: new Set([idx]) };
  }
  const city = app.cityById.get(id);
  return city ? { kind, cityId: city.id, cells: new Set(city.footprint?.length ? city.footprint : [city.cell]), states: new Set() } : null;
}

export function createPlace(app, questions) {
  const entries = new Map();
  for (const q of questions) {
    const e = resolve(app, q);
    if (e) entries.set(q.id, e);
  }
  const mine = {
    cities: new Set([...entries.values()].filter((e) => e.kind !== "state").map((e) => e.cityId)),
    cells: new Set([...entries.values()].flatMap((e) => [...e.cells])),
    states: new Set([...entries.values()].filter((e) => e.kind === "state").map((e) => e.idx)),
    color: COLOR,
  };

  return {
    /** Highlight every place of the Turn. */
    show() {
      app.setHighlight(mine);
    },
    /** Take the highlight off, unless another view has replaced it. */
    hide() {
      if (app.state.highlight === mine) app.setHighlight(null);
    },
    /** Fly to the Question's place, inside what the dock leaves of the map. */
    frame(q) {
      const e = entries.get(q.id);
      const box = e && app.highlightBounds({ cells: e.cells, states: e.states });
      if (box) app.fitBounds(box.x0, box.y0, box.x1, box.y1, FRAME);
    },
    /** The Question a "mapclick" event lands on, or null. A metro is its city or its footprint; the rest of a state is the state. */
    questionAt(ev) {
      const metro = questions.find((q) => {
        const e = entries.get(q.id);
        return e && e.kind !== "state" && (ev.city?.id === e.cityId || (ev.cell >= 0 && e.cells.has(ev.cell)));
      });
      if (metro || ev.city || ev.state == null) return metro ?? null;
      return questions.find((q) => entries.get(q.id)?.kind === "state" && entries.get(q.id).idx === ev.state) ?? null;
    },
  };
}
