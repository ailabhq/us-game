// The map's part of the shareable link: what it writes into the hash (lens, selection, camera) and how it applies a hash
// it was opened with, or came back to with Back / Forward. app/api.js createHashState does the writing and the
// extension keys; this says what the core keys mean.
import { stateIndex } from "../world.js";
import { createHashState } from "./api.js";

/**
 * #state= accepts a FIPS code ("48", "6"), a postal code ("TX", "tx") or a name ("Texas"). Links keep the form
 * they were opened with; the app itself writes FIPS. Returns the state's index, or -1.
 */
export function stateFromHash(w, states, ref) {
  const t = String(ref ?? "").trim();
  if (!t) return -1;
  if (/^\d{1,2}$/.test(t)) return stateIndex(w, t.padStart(2, "0"));
  const k = stateIndex(w, t.toUpperCase());
  if (k >= 0) return k;
  const name = t.toLowerCase().replace(/[_+]/g, " ");
  return w.raw.states.findIndex((st, i) => (states?.[i]?.name || st.name || "").toLowerCase() === name);
}

/**
 * deps: {w, state, cam, session, model (cities, states, lensById), view (app/view.js), lens (app/lens.js), selection
 * (app/selection.js), requestDraw, parts}. `parts.input.held` is the set of held keys, built after this module.
 */
export function createMapUrl({ w, state, cam, session, model, view, lens, selection, requestDraw, parts }) {
  let stateHashRef = null; // {idx, raw}: the form of the #state value the current selection came from
  return createHashState({
    // A flight is not "busy": read() reports its destination. Pans and wheel zooms are, until they settle.
    busy: () => cam.moving && !cam.flight && !parts.input.held.size,
    read() {
      const sel = state.selectedCity ? { city: state.selectedCity.id }
        : state.selectedState != null ? {
          state: stateHashRef && stateHashRef.idx === state.selectedState ? stateHashRef.raw : w.raw.states[state.selectedState]?.fips,
        } : {};
      return {
        lens: state.lens?.id || lens.pending || null,
        ...sel,
        // at = [x km, y km, log2(scale / home-fit scale)]; during a flight, where it will land.
        at: session.userMoved ? (cam.flight ? [cam.flight.x1, cam.flight.y1, Math.log2(cam.flight.s1 / view.fitScale())]
          : [cam.x, cam.y, Math.log2(cam.scale / view.fitScale())]) : null,
      };
    },
    apply(p, { initial }) {
      const found = p.lens ? model.lensById.get(p.lens) || null : null;
      if (found !== state.lens || state.band) lens.setLens(found);
      if (found) lens.dock.remember(found.id);
      lens.pending = p.lens && !found ? p.lens : null;
      const city = p.city ? model.cities.find((c) => c.id === p.city) : null;
      const sIdx = p.state ? stateFromHash(w, model.states, p.state) : -1;
      stateHashRef = sIdx >= 0 ? { idx: sIdx, raw: p.state } : null;
      if (city) {
        if (city !== state.selectedCity) selection.selectCity(city, { fly: !p.at });
      } else if (sIdx >= 0) {
        if (sIdx !== state.selectedState) selection.selectState(sIdx, { fly: !p.at });
      } else if (state.selectedCity || state.selectedState != null) selection.clearSelection();
      if (p.at) {
        const [x, y, z] = p.at;
        const s = cam.clampScale(view.fitScale() * 2 ** z);
        if (initial) {
          cam.stop();
          cam.x = x;
          cam.y = y;
          cam.scale = s;
          cam.clamp();
        } else cam.flyTo(x, y, s, 650);
        session.userMoved = true;
      } else if (!initial && !city && sIdx < 0) {
        const h = view.homeView();
        cam.flyTo(h.x, h.y, h.s, 650);
        session.userMoved = false;
      }
      requestDraw();
    },
  });
}
