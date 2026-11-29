// Reminders before the Lock (#21 point 6). The pipeline writes two static files, an iCalendar `locks.ics` with a "Last
// call" event every Sunday 18:00 ET and an Atom feed `feed.xml`, and nothing is sent to anyone. This module builds the
// three ways to subscribe, from the page's own origin, and remembers that the first-save offer was made once.
import { esc } from "../../format.js";

const KEY = "predict:remind";
export const LOCKS_PATH = "/data/game/locks.ics";
export const FEED_PATH = "/data/game/feed.xml";
export const OFFER_TEXT = "Remind me before Lock?";

/** The links for the page's origin: `webcal` for the calendar app, `google` to subscribe in Google Calendar, `atom` for a reader. */
export function remindLinks(origin = globalThis.location?.origin ?? "") {
  const webcal = `webcal://${String(origin).replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")}${LOCKS_PATH}`;
  return { webcal, google: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`, atom: `${origin}${FEED_PATH}` };
}

/** The three links as HTML, the same on the offer, in Rules and on the Player's record. */
export function remindLinksHtml(origin) {
  const l = remindLinks(origin);
  return `<span class="pr-remind-links" data-pr="remind-links">
    <a href="${esc(l.webcal)}" data-pr="remind-webcal">Add to your calendar</a> \u00b7
    <a href="${esc(l.google)}" data-pr="remind-google" target="_blank" rel="noopener">Google Calendar</a> \u00b7
    <a href="${esc(l.atom)}" data-pr="remind-atom">Atom feed</a></span>`;
}

/** The offer a Player sees once, under their first saved Turn. */
export function remindOfferHtml(origin) {
  return `<section class="pr-remind" data-pr="remind" role="note">
    <h3 class="pr-h3">${esc(OFFER_TEXT)}</h3>
    <p class="pr-sub">A calendar event every Sunday at 18:00 ET before the Lock, and a feed of Prints. Nothing is sent to you: these are public files.</p>
    <p>${remindLinksHtml(origin)}</p>
    <button type="button" class="pr-linkbtn" data-pr="remind-dismiss">No thanks</button>
  </section>`;
}

/** The line that sits in Rules and on the Player's record. */
export function remindLineHtml(origin) {
  return `<p class="pr-sub pr-remind-line" data-pr="remind-line">Remind me before Lock: ${remindLinksHtml(origin)}</p>`;
}

/** Whether this device has been offered the reminders. The offer is made once, the first time a Player's first Turn is saved. */
export function createRemind({ storage }) {
  const offered = () => {
    try {
      return JSON.parse(storage.getItem(KEY) ?? "null")?.offered === true;
    } catch {
      return false;
    }
  };
  return {
    /** True the first time, and records that it was made: a later call, or a reload, answers false. */
    offer() {
      if (offered()) return false;
      try {
        storage.setItem(KEY, JSON.stringify({ v: 1, offered: true }));
      } catch {
        /* private mode: the offer shows again next visit */
      }
      return true;
    },
  };
}
