// The Low, Median and High fields under the chart. They hold exact values, such as claims-sized numbers, and serve
// keyboard and screen-reader use. They hold no copy of the Draft: every paint reads it through `read`, so a Draft that
// changed anywhere else (the chart, another field) can never leave them stale. They step by the Series' decimals.
import { roundTo, validDraft, withField } from "./drafts.js";

const FIELDS = [["low", "Low"], ["median", "Median"], ["high", "High"]];
export const NEGATIVE_TEXT = "This Series can't be negative. Low, Median and High must each be 0 or more.";
export const largeText = (max) => `That is too large to score. Low, Median and High must each be at most ${max.toLocaleString("en-US")}.`;

/** The number a field's text holds, rounded to the Series' decimals, or null when it holds none. */
export function parseField(textValue, decimals) {
  if (textValue.trim() === "") return null;
  const n = Number(textValue);
  return Number.isFinite(n) ? roundTo(n, decimals) : null;
}

/**
 * What typing `textValue` into field `name` does to `draft`: `{draft}` to store (null clears the Draft), `{invalid}`
 * for a value the Draft refuses (a low above the median, a high below it, below 0 when `nonNegative`, which says
 * `reason: "negative"`, or beyond `max` in either direction, which says `reason: "large"`, and covers a figure too big
 * to be a number at all), or `{}` for nothing yet (half-typed text such as "-" or "3.", or an empty field that has
 * nothing to clear).
 */
export function editField(draft, name, textValue, decimals, nonNegative = false, max = Infinity) {
  if (textValue.trim() !== "" && Math.abs(Number(textValue)) > max) return { invalid: true, reason: "large" };
  const v = parseField(textValue, decimals);
  if (v === null) {
    if (textValue.trim() !== "" || !draft) return {};
    return { draft: name === "median" ? null : validDraft({ ...draft, [name]: null }) };
  }
  if (nonNegative && v < 0) return { invalid: true, reason: "negative" };
  const next = withField(draft, name, v);
  return next ? { draft: next } : { invalid: true };
}

/** What each field shows for `draft`. Low and High wait for a median, and show it as their hint. */
export function fieldView(draft, decimals) {
  const text = (v) => (v == null ? "" : v.toFixed(decimals));
  const hint = draft ? text(draft.median) : "";
  return {
    low: { value: text(draft?.low), placeholder: hint, disabled: !draft },
    median: { value: text(draft?.median), placeholder: "", disabled: false },
    high: { value: text(draft?.high), placeholder: hint, disabled: !draft },
  };
}

/**
 * `read()` is the Draft now. `onChange(draft | null)` gets each valid edit and keeps it, so that `read` answers with it
 * afterwards. Clearing the median clears the Draft. Text the browser cannot read as a number, such as a lone "-", is
 * half-typed and changes nothing. A refused value marks the field invalid and changes nothing until the visitor fixes it
 * or leaves the field. Its note stays until the next edit, so that leaving the field by pressing Next or Back does not
 * move that button from under the pointer. `max` is the largest figure a field takes, in either direction.
 */
export function createFields({ host, q, read, onChange, max = Infinity }) {
  const { decimals } = q.series;
  const root = document.createElement("div");
  root.className = "pr-fields";
  root.dataset.pr = "fields";
  const inputs = {};
  const note = document.createElement("p");
  note.className = "pr-err";
  note.dataset.pr = "field-error";
  note.setAttribute("role", "alert");
  note.hidden = true;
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
      const edit = input.validity.badInput ? {} : editField(read(), name, input.value, decimals, q.series.nonNegative, max);
      if (edit.invalid) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
      note.hidden = !edit.reason;
      note.textContent = edit.reason === "negative" ? NEGATIVE_TEXT : edit.reason === "large" ? largeText(max) : "";
      if (edit.draft !== undefined) onChange(edit.draft);
      paint();
    });
    input.addEventListener("change", () => {
      input.removeAttribute("aria-invalid");
      paint(true);
    });
  }
  const unit = document.createElement("span");
  unit.className = "pr-unit";
  root.appendChild(unit);
  root.appendChild(note);

  /** Show the Draft. The field being typed in keeps its text, even a refused one, until the visitor leaves it (`force`). */
  function paint(force = false) {
    const view = fieldView(read(), decimals);
    for (const [name] of FIELDS) {
      const input = inputs[name];
      if (!force && document.activeElement === input) continue;
      input.value = view[name].value;
      input.placeholder = view[name].placeholder;
      if (name !== "median") input.disabled = view[name].disabled;
    }
  }

  paint();
  host.appendChild(root);
  return {
    root,
    refresh: () => {
      note.hidden = true;
      paint();
    },
  };
}
