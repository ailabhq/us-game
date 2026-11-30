import { test } from "node:test";
import assert from "node:assert/strict";
import { createFields, editField, fieldView, parseField } from "./fields.js";
import { numberFieldReads, swapGlobals } from "./testkit.js";

class El {
  constructor(tag) {
    Object.assign(this, { tagName: tag.toUpperCase(), children: [], dataset: {}, attrs: new Map(), handlers: {}, className: "", value: "", validity: { badInput: false }, placeholder: "", disabled: false, textContent: "" });
  }
  appendChild(c) { this.children.push(c); return c; }
  append(...cs) { this.children.push(...cs); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  removeAttribute(k) { this.attrs.delete(k); }
  hasAttribute(k) { return this.attrs.has(k); }
  addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
  fire(type) { for (const fn of this.handlers[type] ?? []) fn(); }
}

const set = swapGlobals(["document"]);

const Q = { series: { decimals: 3, unit: "dollars per gallon" }, step: 0.001 };

/** The fields wired as the sheet wires them: they read the Draft from one place and edits land in it. */
function setup(start = null) {
  const doc = { activeElement: null, createElement: (tag) => new El(tag) };
  set("document", doc);
  const state = { draft: start };
  const host = new El("div");
  const fields = createFields({
    host, q: Q, read: () => state.draft,
    onChange: (d) => { state.draft = d; },
  });
  const find = (name) => host.children[0].children.find((w) => w.className === `pr-field pr-field-${name}`).children[1];
  const inputs = { low: find("low"), median: find("median"), high: find("high") };
  const type = (name, text) => {
    const { value, badInput } = numberFieldReads(text);
    doc.activeElement = inputs[name];
    inputs[name].value = value;
    inputs[name].validity = { badInput };
    inputs[name].fire("input");
  };
  const leave = (name) => {
    inputs[name].fire("change");
    doc.activeElement = null;
  };
  const shown = () => ({ low: inputs.low.value, median: inputs.median.value, high: inputs.high.value });
  return { state, fields, inputs, type, leave, shown };
}

test("a typed median stays in its field when the visitor leaves it, and opens Low and High", () => {
  const { state, inputs, type, leave, shown } = setup();
  assert.equal(inputs.low.disabled, true);
  assert.equal(inputs.high.disabled, true);

  type("median", "3.75");
  assert.deepEqual(state.draft, { median: 3.75, low: null, high: null });
  assert.equal(inputs.low.disabled, false, "Low opens while the median is still focused");
  assert.equal(inputs.high.disabled, false);
  assert.equal(inputs.low.placeholder, "3.750");

  leave("median");
  assert.deepEqual(shown(), { low: "", median: "3.750", high: "" }, "the median is not blanked on blur");
});

test("Low and then High typed one after the other both stay", () => {
  const { state, type, leave, shown } = setup();
  type("median", "3.7");
  leave("median");
  type("low", "3.6");
  leave("low");
  assert.deepEqual(state.draft, { median: 3.7, low: 3.6, high: null });
  type("high", "3.9");
  assert.deepEqual(state.draft, { median: 3.7, low: 3.6, high: 3.9 }, "typing High does not drop Low");
  leave("high");
  assert.deepEqual(shown(), { low: "3.600", median: "3.700", high: "3.900" });
});

test("an edit builds on the Draft as it is now, wherever it last changed", () => {
  const { state, fields, type, leave, shown } = setup({ median: 3.875, low: 3.875, high: 3.875 });
  state.draft = { median: 3.875, low: 3.703, high: 3.875 }; // a chart drag changed it
  fields.refresh();
  assert.equal(shown().low, "3.703", "the refresh shows the change");
  type("high", "3.95");
  leave("high");
  assert.deepEqual(state.draft, { median: 3.875, low: 3.703, high: 3.95 }, "Low is not reverted to its old value");
});

test("a refresh leaves the focused field's text alone", () => {
  const { state, fields, inputs, type } = setup({ median: 3.7, low: null, high: null });
  type("low", "3.");
  state.draft = { median: 3.8, low: null, high: null };
  fields.refresh();
  assert.equal(inputs.low.value, "3.", "half-typed text survives");
  assert.equal(inputs.median.value, "3.800", "the other fields follow");
});

test("a low above the median is refused and the field says so until it is left", () => {
  const { state, inputs, type, leave, shown } = setup({ median: 3.7, low: 3.6, high: null });
  type("low", "3.9");
  assert.equal(inputs.low.hasAttribute("aria-invalid"), true);
  assert.deepEqual(state.draft, { median: 3.7, low: 3.6, high: null }, "nothing stored");
  assert.equal(inputs.low.value, "3.9", "the typed text stays while the visitor is in the field");
  leave("low");
  assert.equal(inputs.low.hasAttribute("aria-invalid"), false);
  assert.equal(shown().low, "3.600", "leaving restores the stored value");
});

test("clearing the median clears the Draft and closes Low and High", () => {
  const { state, inputs, type, leave } = setup({ median: 3.7, low: 3.6, high: 3.9 });
  type("median", "");
  assert.equal(state.draft, null);
  assert.equal(inputs.low.disabled, true);
  assert.equal(inputs.high.disabled, true);
  assert.equal(inputs.low.value, "");
  leave("median");
  assert.equal(inputs.median.value, "");
});

test("clearing Low closes the range end and keeps the median", () => {
  const { state, type } = setup({ median: 3.7, low: 3.6, high: 3.9 });
  type("low", "");
  assert.deepEqual(state.draft, { median: 3.7, low: null, high: 3.9 });
});

test("text that is not a number yet changes nothing, though the browser reads it as an empty field", () => {
  for (const name of ["low", "median", "high"]) {
    const { state, inputs, type } = setup({ median: 3.7, low: 3.6, high: 3.9 });
    type(name, "-");
    assert.deepEqual(state.draft, { median: 3.7, low: 3.6, high: 3.9 }, name);
    assert.equal(inputs[name].hasAttribute("aria-invalid"), false, `${name}: half-typed text is not refused`);
  }
});

test("a value is rounded to the Series' decimals", () => {
  assert.equal(parseField("3.70349", 3), 3.703);
  assert.equal(parseField("  ", 3), null);
  assert.equal(parseField("abc", 3), null);
});

test("editField says what an edit does", () => {
  const d = { median: 3.7, low: 3.6, high: null };
  assert.deepEqual(editField(null, "median", "3.7", 3), { draft: { median: 3.7, low: null, high: null } });
  assert.deepEqual(editField(null, "low", "3.6", 3), { invalid: true }, "no Draft to hold a low");
  assert.deepEqual(editField(d, "low", "3.8", 3), { invalid: true });
  assert.deepEqual(editField(d, "high", "3.5", 3), { invalid: true });
  assert.deepEqual(editField(d, "high", "3.9", 3), { draft: { median: 3.7, low: 3.6, high: 3.9 } });
  assert.deepEqual(editField(d, "low", "", 3), { draft: { median: 3.7, low: null, high: null } });
  assert.deepEqual(editField(d, "median", "", 3), { draft: null });
  assert.deepEqual(editField(null, "median", "-50", 0, true), { invalid: true, reason: "negative" });
  assert.deepEqual(editField(d, "low", "-3", 0, true), { invalid: true, reason: "negative" });
  assert.deepEqual(editField(d, "high", "-3", 0, true), { invalid: true, reason: "negative" });
  assert.deepEqual(editField(null, "median", "-50", 0, false), { draft: { median: -50, low: null, high: null } }, "a Series that can go negative takes it");
  assert.deepEqual(editField(null, "median", "0", 0, true), { draft: { median: 0, low: null, high: null } }, "0 is not negative");
  assert.deepEqual(editField(null, "median", "", 3), {}, "nothing to clear");
  assert.deepEqual(editField(d, "high", "x", 3), {});
});

test("editField refuses a figure beyond the limit in either direction, and one too big to be a number, and only when it has one", () => {
  const d = { median: 3.7, low: null, high: null };
  const big = { invalid: true, reason: "large" };
  assert.deepEqual(editField(null, "median", "1e308", 3, false, 1e9), big);
  assert.deepEqual(editField(null, "median", "-1e308", 3, false, 1e9), big);
  assert.deepEqual(editField(d, "high", "1e999", 3, false, 1e9), big, "Infinity is beyond any limit");
  assert.deepEqual(editField(d, "low", "-1e999", 3, false, 1e9), big);
  assert.deepEqual(editField(null, "median", "1000000001", 0, false, 1e9), big);
  assert.deepEqual(editField(null, "median", "1000000000", 0, false, 1e9), { draft: { median: 1e9, low: null, high: null } }, "the limit itself is taken");
  assert.deepEqual(editField(null, "median", "-1000000000", 0, false, 1e9), { draft: { median: -1e9, low: null, high: null } });
  assert.deepEqual(editField(d, "median", "", 3, false, 1e9), { draft: null }, "clearing still clears");
  assert.deepEqual(editField(d, "median", "-", 3, false, 1e9), {}, "half-typed text is still nothing yet");
  assert.deepEqual(editField(null, "median", "1e308", 0), { draft: { median: 1e308, low: null, high: null } }, "no limit, no refusal: a live Turn is as it was");
});

test("fieldView shows the Draft, with Low and High disabled until there is a median", () => {
  assert.deepEqual(fieldView(null, 3), {
    low: { value: "", placeholder: "", disabled: true },
    median: { value: "", placeholder: "", disabled: false },
    high: { value: "", placeholder: "", disabled: true },
  });
  assert.deepEqual(fieldView({ median: 3.7, low: 3.6, high: null }, 3), {
    low: { value: "3.600", placeholder: "3.700", disabled: false },
    median: { value: "3.700", placeholder: "", disabled: false },
    high: { value: "", placeholder: "3.700", disabled: false },
  });
});
