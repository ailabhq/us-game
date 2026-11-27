// The Low, Median and High fields under the chart. They hold exact values, such as claims-sized numbers, and serve
// keyboard and screen-reader use. They stay in sync with the chart both ways and step by the Series' decimals.
import { roundTo, validDraft, withField } from "./drafts.js";

const FIELDS = [["low", "Low"], ["median", "Median"], ["high", "High"]];

/** The number a field's text holds, rounded to the Series' decimals, or null when it holds none. */
export function parseField(textValue, decimals) {
  if (textValue.trim() === "") return null;
  const n = Number(textValue);
  return Number.isFinite(n) ? roundTo(n, decimals) : null;
}

/**
 * `onChange(draft | null)` gets each valid edit. Clearing the median clears the Draft. A low above the median, or a
 * high below it, marks the field invalid and changes nothing until the visitor fixes it or leaves the field.
 */
export function createFields({ host, q, draft, onChange }) {
  const { decimals } = q.series;
  let current = draft;
  const root = document.createElement("div");
  root.className = "pr-fields";
  root.dataset.pr = "fields";
  const inputs = {};
  for (const [name, label] of FIELDS) {
    const wrap = document.createElement("label");
    wrap.className = `pr-field pr-field-${name}`;
    const span = document.createElement("span");
    span.textContent = label;
    const input = document.createElement("input");
    Object.assign(input, { type: "number", inputMode: "decimal", step: String(q.step), name });
    input.dataset.pr = `field-${name}`;
    input.setAttribute("aria-label", `${label}, ${q.series.unit}`);
    wrap.append(span, input);
    root.appendChild(wrap);
    inputs[name] = input;

    input.addEventListener("input", () => {
      const v = parseField(input.value, decimals);
      if (v === null) {
        input.removeAttribute("aria-invalid");
        if (input.value.trim() !== "" || !current) return; // half-typed text such as "-" or "3."
        if (name === "median") onChange(null);
        else onChange(validDraft({ ...current, [name]: null }));
        return;
      }
      const next = withField(current, name, v);
      if (!next) {
        input.setAttribute("aria-invalid", "true");
        return;
      }
      input.removeAttribute("aria-invalid");
      onChange(next);
    });
    input.addEventListener("change", () => {
      input.removeAttribute("aria-invalid");
      paint(true);
    });
  }
  const unit = document.createElement("span");
  unit.className = "pr-unit";
  unit.textContent = q.series.unit;
  root.appendChild(unit);

  function paint(force = false) {
    for (const [name] of FIELDS) {
      const input = inputs[name];
      if (!force && document.activeElement === input && !input.hasAttribute("aria-invalid")) continue; // the visitor is typing here
      const v = current?.[name] ?? null;
      input.value = v === null ? "" : v.toFixed(decimals);
      input.placeholder = name !== "median" && current ? current.median.toFixed(decimals) : "";
      if (name !== "median") input.disabled = !current;
    }
  }

  paint();
  host.appendChild(root);
  return {
    root,
    update(next) {
      current = next;
      paint();
    },
  };
}
