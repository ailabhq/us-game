import { test } from "node:test";
import assert from "node:assert/strict";
import { FEED_PATH, LOCKS_PATH, OFFER_TEXT, createRemind, remindLineHtml, remindLinks, remindLinksHtml, remindOfferHtml } from "./remind.js";
import { createDocument, recordingStorage } from "./testkit.js";

test("the three links are built from the page's own origin and point at the pipeline's files", () => {
  const l = remindLinks("https://usgame.test");
  assert.equal(l.webcal, "webcal://usgame.test/data/game/locks.ics");
  assert.equal(l.atom, "https://usgame.test/data/game/feed.xml");
  assert.equal(l.google, `https://calendar.google.com/calendar/r?cid=${encodeURIComponent("webcal://usgame.test/data/game/locks.ics")}`);
  assert.equal(LOCKS_PATH, "/data/game/locks.ics");
  assert.equal(FEED_PATH, "/data/game/feed.xml");
  const local = remindLinks("http://127.0.0.1:9901");
  assert.equal(local.webcal, "webcal://127.0.0.1:9901/data/game/locks.ics", "a host with a port keeps it");
  assert.equal(local.atom, "http://127.0.0.1:9901/data/game/feed.xml");
});

test("the links name no host of their own", () => {
  for (const origin of ["https://a.example", "http://localhost:9902"]) {
    const html = remindLinksHtml(origin) + remindOfferHtml(origin) + remindLineHtml(origin);
    assert.ok(!html.includes("karpathy.ai"), origin);
    assert.ok(html.includes(origin.replace(/^https?:\/\//, "")));
  }
});

test("the offer asks once, with all three links and a way to say no", () => {
  const doc = createDocument();
  const host = doc.createElement("div");
  host.innerHTML = remindOfferHtml("https://usgame.test");
  const q = (s) => host.querySelector(s);
  assert.equal(q("h3").textContent, OFFER_TEXT);
  assert.equal(OFFER_TEXT, "Remind me before Lock?");
  assert.equal(q('[data-pr="remind-webcal"]').getAttribute("href"), "webcal://usgame.test/data/game/locks.ics");
  assert.match(q('[data-pr="remind-google"]').getAttribute("href"), /^https:\/\/calendar\.google\.com\/calendar\/r\?cid=webcal/);
  assert.equal(q('[data-pr="remind-google"]').getAttribute("rel"), "noopener", "the Google link leaves the site without a handle back");
  assert.equal(q('[data-pr="remind-atom"]').getAttribute("href"), "https://usgame.test/data/game/feed.xml");
  assert.ok(q('[data-pr="remind-dismiss"]'));
});

test("the line in Rules and on the record carries the same three links", () => {
  const host = createDocument().createElement("div");
  host.innerHTML = remindLineHtml("https://usgame.test");
  assert.deepEqual(host.querySelectorAll("a").map((a) => a.getAttribute("href")), [
    "webcal://usgame.test/data/game/locks.ics",
    remindLinks("https://usgame.test").google,
    "https://usgame.test/data/game/feed.xml",
  ]);
  assert.match(host.textContent, /^Remind me before Lock:/);
});

test("the offer is made once on a device, and a reload does not make it again", () => {
  const storage = recordingStorage();
  assert.equal(createRemind({ storage }).offer(), true);
  assert.equal(createRemind({ storage }).offer(), false, "a new page on the same device");
  assert.equal(createRemind({ storage }).offer(), false);
  assert.equal(storage.written.length, 1, "one write");
  assert.ok(storage.written[0].startsWith("predict:remind="), "under one key");
});

test("a storage that refuses or holds junk still offers, and never throws", () => {
  const refusing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  assert.equal(createRemind({ storage: refusing }).offer(), true);
  const junk = { getItem: () => "{not json", setItem() {} };
  assert.equal(createRemind({ storage: junk }).offer(), true);
  const wrong = { getItem: () => JSON.stringify({ offered: "yes" }), setItem() {} };
  assert.equal(createRemind({ storage: wrong }).offer(), true, "only a recorded `true` counts");
});
