import { test } from "node:test";
import assert from "node:assert/strict";
import { createShare, popoverTop, resultLink, scenarioLink } from "./share.js";
import { createDocument, settle } from "./testkit.js";

const LINK = "https://usgame.test/r/11111111-aaaa/2026-W50";

/** Words a visitor can read: not a code, not empty. A copy edit keeps it true. */
const inWords = (s) => /[a-z]{3,} [a-z]{2,}/i.test(s ?? "");

/** The popover over a fake document, with the cards module, the clipboard and the share sheet as the test sets them. */
function rig({ clipboard = { writeText: async () => {} }, canShare, share, spec = () => ({ kind: "turn" }), render } = {}) {
  const doc = createDocument();
  const anchor = doc.createElement("button");
  doc.body.appendChild(anchor);
  const downloads = [];
  doc.body.addEventListener("click", (e) => {
    if (e.target.tagName === "A") downloads.push({ href: e.target.href, name: e.target.download });
  });
  const state = { loaded: 0, copied: [], toasts: [], blobs: [], shared: [], revoked: [] };
  const nav = { clipboard: { writeText: async (t) => (state.copied.push(t), clipboard.writeText(t)) }, canShare, share: share && (async (d) => (state.shared.push(d), share(d))) };
  const win = {
    File: globalThis.File, innerWidth: 1200, performance: { now: () => 5 }, setTimeout: () => 0,
    URL: { createObjectURL: (b) => (state.blobs.push(b), "blob:card"), revokeObjectURL: (u) => state.revoked.push(u) },
  };
  const loadCards = async () => {
    state.loaded += 1;
    return { renderCard: render ?? ((s) => ({ toBlob: (cb) => cb(new Blob([JSON.stringify(s)], { type: "image/png" })) })) };
  };
  const share_ = createShare({ doc, nav, win, loadCards, onToast: (t) => state.toasts.push(t) });
  const target = { title: "Turn card \u00b7 2026-W50", link: LINK, fileName: "turn-2026-W50.png", spec };
  const $ = (s) => doc.body.querySelector(s);
  return { doc, anchor, share: share_, target, state, downloads, $, text: (s) => $(s)?.textContent ?? null, open: (t = target) => share_.open(t, anchor) };
}

test("nothing is built until the first Share, and the popover offers Copy link and Download image", () => {
  const r = rig();
  assert.equal(r.$('[data-pr="share-pop"]'), null);
  assert.equal(r.share.isOpen, false);
  r.open();
  assert.equal(r.share.isOpen, true);
  assert.equal(r.$('[data-pr="share-pop"]').hidden, false);
  assert.equal(r.text('[data-pr="share-copy"]'), "Copy link");
  assert.match(r.text('[data-pr="share-download"]'), /^Download image/);
  assert.equal(r.$('[data-pr="share-native"]'), null, "a browser with no canShare has no Share\u2026");
  assert.equal(r.anchor.getAttribute("aria-expanded"), "true");
});

test("Copy link writes the link, says so, and falls back to a box when the clipboard refuses", async () => {
  const r = rig();
  r.open();
  r.$('[data-pr="share-copy"]').click();
  await settle();
  assert.deepEqual(r.state.copied, [LINK]);
  const copied = r.text('[data-pr="share-status"]');
  assert.ok(inWords(copied), "the popover says it in words");
  assert.equal(r.state.toasts.length, 1, "and the page says it once");
  assert.ok(inWords(r.state.toasts[0]));
  const refused = rig({ clipboard: { writeText: async () => { throw new Error("denied"); } } });
  refused.open();
  refused.$('[data-pr="share-copy"]').click();
  await settle();
  const asks = refused.text('[data-pr="share-status"]');
  assert.ok(inWords(asks), "a refused copy says what to do instead");
  assert.notEqual(asks, copied, "and does not read as a copy that worked");
  assert.equal(refused.$('[data-pr="share-url"]').hidden, false);
  assert.equal(refused.$('[data-pr="share-url"]').value, LINK);
});

test("Download image loads the cards only when asked, then saves the file under the card's name", async () => {
  const r = rig({ spec: (cards) => ({ kind: "turn", gotCards: !!cards.renderCard }) });
  r.open();
  assert.equal(r.state.loaded, 0, "opening the popover loads no card code");
  r.$('[data-pr="share-download"]').click();
  await settle();
  assert.equal(r.state.loaded, 1);
  assert.deepEqual(r.downloads, [{ href: "blob:card", name: "turn-2026-W50.png" }]);
  assert.ok(r.text('[data-pr="share-status"]').includes("turn-2026-W50.png"), "the status names the file that was saved");
  assert.equal(r.state.blobs[0].type, "image/png");
  assert.equal(JSON.parse(await r.state.blobs[0].text()).gotCards, true, "the spec is built from the loaded module");
  assert.equal(r.$('[data-pr="share-pop"]').getAttribute("data-draw-ms"), "0", "the time of the draw is on the popover");
  assert.equal(r.$("a"), null, "the temporary anchor is removed");
});

test("a card that cannot be drawn says so and saves nothing", async () => {
  for (const r of [rig({ spec: () => null }), rig({ render: () => ({ toBlob: (cb) => cb(null) }) }), rig({ render: () => { throw new Error("no canvas"); } })]) {
    r.open();
    r.$('[data-pr="share-download"]').click();
    await settle();
    const said = r.text('[data-pr="share-status"]');
    assert.ok(inWords(said), "a failure is said in words");
    assert.equal(said.includes("turn-2026-W50.png"), false, "and does not claim a file was saved");
    assert.deepEqual(r.downloads, []);
  }
});

test("Share\u2026 shows only where canShare takes a file, and sends the card as a PNG with the link", async () => {
  const can = rig({ canShare: () => true, share: async () => {} });
  can.open();
  assert.ok(can.$('[data-pr="share-native"]'));
  can.$('[data-pr="share-native"]').click();
  await settle();
  const [data] = can.state.shared;
  assert.equal(data.files.length, 1);
  assert.deepEqual([data.files[0].name, data.files[0].type], ["turn-2026-W50.png", "image/png"]);
  assert.equal(data.url, LINK);
  assert.equal(data.title, can.target.title);
  const probe = [];
  const no = rig({ canShare: (d) => (probe.push(d), false) });
  no.open();
  assert.equal(no.$('[data-pr="share-native"]'), null);
  assert.equal(probe[0].files.length, 1, "canShare is asked about a file, not about a link");
  const throws = rig({ canShare: () => { throw new Error("x"); } });
  throws.open();
  assert.equal(throws.$('[data-pr="share-native"]'), null);
});

test("a share the visitor cancels is not an error", async () => {
  const cancelled = rig({ canShare: () => true, share: async () => { const e = new Error("cancelled"); e.name = "AbortError"; throw e; } });
  cancelled.open();
  cancelled.$('[data-pr="share-native"]').click();
  await settle();
  assert.equal(cancelled.text('[data-pr="share-status"]'), "");
  const failed = rig({ canShare: () => true, share: async () => { throw new Error("nope"); } });
  failed.open();
  failed.$('[data-pr="share-native"]').click();
  await settle();
  assert.ok(inWords(failed.text('[data-pr="share-status"]')), "a failed share says so in words, where a cancelled one says nothing");
});

test("Escape and a press outside close the popover, and a press inside does not", () => {
  const r = rig();
  r.open();
  r.$('[data-pr="share-copy"]').pointer("pointerdown");
  assert.equal(r.share.isOpen, true);
  r.$('[data-pr="share-pop"]').press("Escape");
  assert.equal(r.share.isOpen, false);
  assert.equal(r.anchor.getAttribute("aria-expanded"), "false");
  r.open();
  r.anchor.pointer("pointerdown");
  assert.equal(r.share.isOpen, true, "a press on the button that opened it is the button's own toggle");
  r.doc.body.pointer("pointerdown");
  assert.equal(r.share.isOpen, false);
});

test("Tab to another control closes the popover without taking focus back, and Escape from there closes it too", () => {
  const r = rig();
  const other = r.doc.createElement("button");
  r.doc.body.appendChild(other);
  r.anchor.focus();
  r.open();
  const item = r.$('[data-pr="share-copy"]');
  item.dispatchEvent({ type: "focusin" });
  assert.equal(r.share.isOpen, true, "focus moving inside the popover keeps it open");
  r.anchor.dispatchEvent({ type: "focusin" });
  assert.equal(r.share.isOpen, true, "and so does focus on the button that opened it");
  other.focus();
  other.dispatchEvent({ type: "focusin" });
  assert.equal(r.share.isOpen, false, "focus left the popover for the page");
  assert.equal(r.anchor.getAttribute("aria-expanded"), "false");
  assert.equal(r.doc.activeElement, other, "the visitor's focus is where they put it");
  r.anchor.focus();
  r.open();
  other.focus();
  other.press("Escape");
  assert.equal(r.share.isOpen, false, "Escape closes it from wherever focus is");
  assert.equal(r.doc.activeElement, r.anchor, "and focus goes back to the button that opened it");
  other.press("Escape");
  assert.equal(r.share.isOpen, false, "an Escape with nothing open does nothing");
});

test("the popover never leaves the viewport sideways: its right edge is held inside, and its left inside the page", () => {
  const r = rig();
  const at = (right) => {
    r.anchor.getBoundingClientRect = () => ({ left: right - 80, right, top: 100, bottom: 130, width: 80, height: 30 });
    r.open();
    return r.$('[data-pr="share-pop"]').style.left;
  };
  assert.equal(at(1000), "750px", "under the button, right edges level");
  assert.equal(at(1190), "940px");
  assert.equal(at(1500), "942px", "a button past the viewport's right edge: held 8px inside it");
  assert.equal(at(100), "8px", "and one near the left edge: held 8px inside it");
});

test("the card's title is text in the popover, never markup", () => {
  const r = rig();
  r.open({ ...r.target, title: '<img src=x onerror="window.__xss=1"> & "q"' });
  assert.equal(r.$("img"), null);
  assert.equal(r.text('[data-pr="share-what"]'), '<img src=x onerror="window.__xss=1"> & "q"');
});

test("a result's link is a path on the page's origin, a Scenario's is the Scenario and never an /r/ path", () => {
  assert.equal(resultLink("https://usgame.test", { turn: "2026-W50", player: "p1", question: null }), "https://usgame.test/r/p1/2026-W50");
  assert.equal(resultLink("https://usgame.test", { turn: "2026-W50", player: null, question: "EIA-OH/2026-12-07" }), "https://usgame.test/t/2026-W50/EIA-OH/2026-12-07");
  const s = scenarioLink("https://usgame.test", "warmup-2019");
  assert.equal(s, "https://usgame.test/#scenario=warmup-2019");
  assert.ok(!s.includes("/r/") && !s.includes("/t/"));
  assert.equal(scenarioLink("http://127.0.0.1:9901", "a b/c"), "http://127.0.0.1:9901/#scenario=a%20b%2Fc");
});

test("the popover sits under its anchor, flips above it near the bottom of the viewport, and never leaves the top", () => {
  assert.equal(popoverTop({ top: 100, bottom: 130 }, 127, 900), 138);
  assert.equal(popoverTop({ top: 842, bottom: 877 }, 127, 900), 707, "no room below: above the anchor");
  assert.equal(popoverTop({ top: 20, bottom: 50 }, 127, 120), 8, "room nowhere: held inside the top edge");
});
