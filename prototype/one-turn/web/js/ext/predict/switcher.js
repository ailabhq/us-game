// PROTOTYPE (fnefh/us-game#10): floating bar, not part of any design. Left/right cycles ?variant= (← / → keys too,
// so arrow-key panning is off while it is up; WASD still pans). The second row is the sim clock: Open → Lock → each
// Release. Only shown on localhost, so a stray copy can't ship it.
import { esc } from "./ui.js";

export function mountSwitcher({ variants, current, onVariant, store }) {
  if (!["localhost", "127.0.0.1"].includes(location.hostname)) return () => {};
  const bar = document.createElement("div");
  bar.className = "proto-bar";
  document.body.appendChild(bar);
  const keys = Object.keys(variants);
  let cur = current;

  function render() {
    bar.innerHTML = `<div class="px-row"><button data-step="-1" aria-label="Previous variant">◀</button>
        <span class="px-label"><b>${esc(cur)}</b> · ${esc(variants[cur].name)}</span>
        <button data-step="1" aria-label="Next variant">▶</button><span class="px-tag">PROTOTYPE</span></div>
      <div class="px-row px-sim"><span class="px-clock">sim clock:</span>${store.PHASES.map((p, i) => `<button data-phase="${i}" class="${i === store.phase ? "on" : i < store.phase ? "past" : ""}">${esc(p.label)}</button>`).join("")}</div>`;
  }
  const step = (d) => {
    cur = keys[(keys.indexOf(cur) + d + keys.length) % keys.length];
    onVariant(cur);
    render();
  };
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.step) step(+b.dataset.step);
    if (b.dataset.phase) store.setPhase(+b.dataset.phase);
  });
  const onKey = (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const t = e.target;
    if (t.closest?.("input, textarea, [contenteditable], [role=slider], select")) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    step(e.key === "ArrowRight" ? 1 : -1);
  };
  addEventListener("keydown", onKey, true);
  const off = store.subscribe((ev) => ev.type === "phase" && render());
  render();
  return () => { removeEventListener("keydown", onKey, true); off(); bar.remove(); };
}
