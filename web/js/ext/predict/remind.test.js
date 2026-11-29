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

test("nothing is shown until a save earns it, and an earned offer shows once, even across a reload", () => {
  const storage = recordingStorage();
  assert.equal(createRemind({ storage }).show(), false, "not earned");
  createRemind({ storage }).earn();
  assert.equal(storage.getItem("predict:remind"), '{"v":1,"pending":true}', "earning stores it, and does not mark the device as offered");
  assert.equal(createRemind({ storage }).show(), true, "a new page on the same device still owes it");
  assert.equal(storage.getItem("predict:remind"), '{"v":1,"offered":true}');
  assert.equal(createRemind({ storage }).show(), false, "a reload after it showed");
  const again = createRemind({ storage });
  again.earn();
  assert.equal(again.show(), false, "a device that has shown it earns nothing more");
  assert.equal(storage.written.length, 2, "pending, then offered");
});

test("a storage that refuses or holds junk still shows an earned offer on this page, and never throws", () => {
  const refusing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  const remind = createRemind({ storage: refusing });
  remind.earn();
  assert.equal(remind.show(), true);
  assert.equal(remind.show(), false);
  const junk = { getItem: () => "{not json", setItem() {} };
  const fromJunk = createRemind({ storage: junk });
  fromJunk.earn();
  assert.equal(fromJunk.show(), true);
  const wrong = { getItem: () => JSON.stringify({ offered: "yes" }), setItem() {} };
  const fromWrong = createRemind({ storage: wrong });
  fromWrong.earn();
  assert.equal(fromWrong.show(), true, "only a recorded `true` counts as shown");
  assert.equal(createRemind({ storage: junk }).show(), false, "a page that earned nothing shows nothing");
});
