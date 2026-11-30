// Which city or state is selected: its panel, the camera flight to it, the screen-reader announcement, the canvas label,
// and the "select" event.
//
// deps: {w, state, canvas, model (app/data.js: cities, nation, states), events, app (for app.panels), view
// (app/view.js), requestDraw, parts}. `parts` holds what boot builds after this module: url, pedia, optional, needs.
import { hideTooltip } from "../ui/tooltip.js";

export function createSelection({ w, state, canvas, model, events, app, view, requestDraw, parts }) {
  const announceEl = document.getElementById("announce");
  const announce = (text) => {
    announceEl.textContent = "";
    setTimeout(() => (announceEl.textContent = text), 30);
  };
  const stateName = (idx) => model.states?.[idx]?.name || w.raw.states[idx]?.name || "State";

  function describeCanvas() {
    const bits = ["Hex map of the contiguous United States", state.lens ? `coloured by the ${state.lens.name} lens` : "showing terrain"];
    if (state.selectedCity) bits.push(`${state.selectedCity.name} selected`);
    else if (state.selectedState != null) bits.push(`${stateName(state.selectedState)} selected`);
    canvas.setAttribute("aria-label", bits.join(", "));
  }

  const panelCtx = () => ({
    w, nation: model.nation, states: model.states, cities: model.cities, statesFailed: parts.optional.failed("states"),
    onClose: () => clearSelection(),
    onPedia: () => parts.pedia.open("Yields"),
    onState: (idx) => selectState(idx, { fly: true }),
    onCity: (city) => selectCity(city, { fly: true }),
  });

  function selectCity(city, { fly = true } = {}) {
    if (!city) return clearSelection();
    state.selectedCity = city;
    state.selectedState = null;
    app.panels.city(city, panelCtx());
    if (fly && city.cell != null) view.focusCity(city);
    announce(`${city.name} selected. ${city.full || ""}`);
    afterSelect();
  }

  function selectState(idx, { fly = false } = {}) {
    if (idx == null || !w.raw.states[idx]) return clearSelection();
    state.selectedCity = null;
    state.selectedState = idx;
    app.panels.state(idx, panelCtx());
    parts.needs("states");
    if (fly) view.focusState(idx);
    announce(`${stateName(idx)} selected.`);
    afterSelect();
  }

  function clearSelection() {
    const had = state.selectedCity || state.selectedState != null;
    state.selectedCity = null;
    state.selectedState = null;
    app.panels.close();
    if (had) announce("Selection closed.");
    afterSelect();
  }

  let lastSelSig = "";
  function afterSelect() {
    hideTooltip();
    describeCanvas();
    requestDraw();
    parts.url.schedule();
    const sig = state.selectedCity ? `c${state.selectedCity.id}` : state.selectedState != null ? `s${state.selectedState}` : "";
    if (sig !== lastSelSig) {
      lastSelSig = sig;
      events.emit("select", state.selectedCity ? { kind: "city", city: state.selectedCity }
        : state.selectedState != null ? { kind: "state", index: state.selectedState, state: model.states?.[state.selectedState] ?? null, info: w.raw.states[state.selectedState] }
          : null);
    }
  }

  return { announce, stateName, describeCanvas, panelCtx, selectCity, selectState, clearSelection };
}
