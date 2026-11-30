// The page's own buttons and notices around the map: the top-bar icons, the toast, the Resources and minimap toggles,
// and moving focus into an opened panel. Each takes the elements index.html provides.
import { icon } from "../ui/icon.js";

const setBtn = (id, html) => {
  const b = document.getElementById(id);
  if (b) b.innerHTML = html;
  return b;
};

/** Puts the icons in the top-bar buttons and the search box. */
export function paintTopbarIcons() {
  setBtn("btn-share", `${icon("share", "🔗", { size: 15 })}<span class="lbl">Share</span>`);
  setBtn("btn-help", icon("help", "?", { size: 15 }));
  setBtn("btn-pedia", `${icon("pedia", "📖", { size: 16 })}<span class="lbl">Almanac</span>`);
  const searchIc = document.querySelector(".search-ic");
  if (searchIc) searchIc.innerHTML = icon("search", "🔍", { size: 14 });
  document.querySelector(".search-kbd")?.setAttribute("title", "Press / or Ctrl K to search");
}

/** toast(msg) shows `msg` in the corner for a moment. */
export function createToast() {
  const toastEl = document.getElementById("toast");
  let toastTimer = 0;
  return (msg) => {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastEl.hidden = true), 1800);
  };
}

/** Keyboard focus follows a panel the visitor opened from a report. */
export function focusPanel() {
  const p = document.getElementById("city-panel");
  if (!p || p.hidden) return;
  if (!p.hasAttribute("tabindex")) p.tabIndex = -1;
  p.focus({ preventScroll: true });
}

/** The Resources button, shown only when the build has resources: {resBtn, syncResBtn()}. deps: {w, state, requestDraw}. */
export function createResourcesToggle({ w, state, requestDraw }) {
  const resBtn = document.getElementById("btn-res");
  const syncResBtn = () => {
    if (!resBtn) return;
    resBtn.hidden = !w.resources;
    resBtn.classList.toggle("active", state.showResources);
    resBtn.setAttribute("aria-pressed", String(state.showResources));
  };
  if (resBtn) {
    resBtn.innerHTML = `${icon("resources", "⛏️", { size: 15 })}<span>Resources</span>`;
    resBtn.onclick = () => {
      state.showResources = !state.showResources;
      syncResBtn();
      requestDraw();
    };
  }
  syncResBtn();
  return { resBtn, syncResBtn };
}

/** The minimap button shows and hides the minimap. */
export function installMinimapToggle(minimap) {
  const mmBtn = document.getElementById("btn-minimap");
  if (!mmBtn) return;
  mmBtn.innerHTML = icon("terrain", "🗺️", { size: 18 });
  mmBtn.onclick = () => {
    const on = !document.body.classList.contains("minimap-on");
    document.body.classList.toggle("minimap-on", on);
    mmBtn.setAttribute("aria-pressed", String(on));
    mmBtn.setAttribute("aria-label", on ? "Hide the minimap" : "Show the minimap");
    minimap.draw();
  };
}
