// The Share popover of a result (#21 point 3). Copy link always, Download image always, and "Share…" only on a device
// whose `navigator.canShare({files})` takes the card. The card is drawn when the visitor asks for the image, not before:
// cards.js is imported on that first press, so a visitor who never shares never loads it.
//
// The links are paths on the page's own origin (routes.js writes them). A link before the Lock carries no Forecast
// value and no sign of whether the sharer forecast. A Scenario's link opens the Scenario, never an /r/ path.
import { esc } from "../../format.js";
import { linkPath } from "./routes.js";

/** `https://host/r/<player>/<turn>/<question>`, or `/t/<turn>...` with no player. */
export const resultLink = (origin, target) => `${origin}${linkPath(target)}`;

/** The link of a Scenario: the page that plays it, which a stranger can open. */
export const scenarioLink = (origin, id) => `${origin}/#scenario=${encodeURIComponent(id)}`;

/** A file name from an id: the Question's `/` and anything else a file system objects to become `-`. */
export const fileSlug = (id) => String(id).replace(/[^A-Za-z0-9._-]+/g, "-");

/** Under the anchor, or above it when the viewport has no room below, and never above the viewport's top. */
export function popoverTop(anchorRect, height, viewportHeight) {
  const below = anchorRect.bottom + 8;
  return Math.round(below + height <= viewportHeight - 8 ? below : Math.max(8, anchorRect.top - height - 8));
}

const IMAGE_TYPE = "image/png";

/**
 * `doc`, `nav` and `win` are the page's own, and `loadCards()` answers the cards.js module. `onToast(text)` says a link was
 * copied. `open(target, anchor)` shows the popover under `anchor` for `target`, {title, link, fileName, spec()}.
 */
export function createShare({ doc = document, nav = globalThis.navigator, win = globalThis, loadCards = () => import("./cards.js"), onToast = () => {} } = {}) {
  let pop = null;
  let status = null;
  let urlBox = null;
  let target = null;
  let anchor = null;
  let restore = null;

  /** Whether this device's share sheet takes an image file. A probe file stands in for the card. */
  function nativeFiles() {
    try {
      return typeof nav?.canShare === "function" && typeof win.File === "function" && nav.canShare({ files: [new win.File([""], "card.png", { type: IMAGE_TYPE })] });
    } catch {
      return false;
    }
  }

  /** The card as a PNG blob. `data-draw-ms` on the popover holds the time of the draw and the encode, once cards.js is loaded. */
  async function cardBlob() {
    const cards = await loadCards();
    const started = win.performance.now();
    const spec = target.spec(cards);
    if (!spec) throw new Error("no card");
    const canvas = cards.renderCard(spec, doc);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, IMAGE_TYPE));
    if (!blob) throw new Error("toBlob failed");
    pop.setAttribute("data-draw-ms", String(Math.round(win.performance.now() - started)));
    return blob;
  }

  async function copy() {
    const { link } = target;
    try {
      await nav.clipboard.writeText(link);
      status.textContent = "Link copied to the clipboard";
      onToast("Link copied");
    } catch {
      status.textContent = "Copy this link:";
      urlBox.hidden = false;
      urlBox.value = link;
      urlBox.focus();
      urlBox.select?.();
    }
  }

  async function download() {
    status.textContent = "Drawing the card\u2026";
    try {
      const blob = await cardBlob();
      const a = doc.createElement("a");
      a.href = win.URL.createObjectURL(blob);
      a.download = target.fileName;
      doc.body.appendChild(a);
      a.click();
      a.remove();
      win.setTimeout(() => win.URL.revokeObjectURL(a.href), 4000);
      status.textContent = `Saved ${a.download}`;
    } catch {
      status.textContent = "Could not create the image in this browser.";
    }
  }

  async function nativeShare() {
    status.textContent = "Drawing the card\u2026";
    try {
      const blob = await cardBlob();
      const data = { files: [new win.File([blob], target.fileName, { type: IMAGE_TYPE })], title: target.title, text: target.title, url: target.link };
      await nav.share(nav.canShare(data) ? data : { files: data.files, title: target.title });
      status.textContent = "";
    } catch (err) {
      status.textContent = err?.name === "AbortError" ? "" : "Could not share from this browser.";
    }
  }

  function close(restoreFocus = true) {
    if (!pop || pop.hidden) return;
    pop.hidden = true;
    anchor?.setAttribute?.("aria-expanded", "false");
    if (restoreFocus && restore && doc.body.contains(restore)) restore.focus();
  }

  function build() {
    pop = doc.createElement("div");
    pop.className = "panel share-pop pr-share-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Share this result");
    pop.setAttribute("data-pr", "share-pop");
    pop.hidden = true;
    doc.body.appendChild(pop);
    pop.addEventListener("click", (e) => {
      const act = e.target.closest?.("[data-act]")?.getAttribute("data-act");
      if (act === "copy") copy();
      else if (act === "image") download();
      else if (act === "native") nativeShare();
    });
    pop.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation?.();
        close();
      }
    });
    doc.addEventListener("pointerdown", (e) => {
      if (!pop.hidden && !pop.contains(e.target) && !anchor?.contains?.(e.target)) close(false);
    });
    // Tab leaves the popover for the page: it closes, and Escape, which the popover no longer hears, closes it from where focus is.
    doc.addEventListener("focusin", (e) => {
      if (!pop.hidden && !pop.contains(e.target) && !anchor?.contains?.(e.target)) close(false);
    });
    doc.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !pop.hidden && !pop.contains(e.target)) close();
    });
  }

  function place() {
    const r = anchor.getBoundingClientRect();
    const width = pop.offsetWidth || 250;
    const style = pop.style ?? {};
    style.top = `${popoverTop(r, pop.offsetHeight || 140, win.innerHeight ?? 800)}px`;
    style.left = `${Math.max(8, Math.min((win.innerWidth ?? 1200) - width - 8, Math.round(r.right - width)))}px`;
  }

  return {
    open(next, from) {
      if (!pop) build();
      target = next;
      anchor = from;
      restore = doc.activeElement;
      pop.innerHTML = `<div class="sp-title">Share this result</div>
        <p class="sp-what" data-pr="share-what">${esc(next.title)}</p>
        <button type="button" class="sp-item" data-act="copy" data-pr="share-copy"><span>Copy link</span></button>
        <button type="button" class="sp-item" data-act="image" data-pr="share-download"><span>Download image <span class="muted">1600\u00d7900 PNG</span></span></button>
        ${nativeFiles() ? `<button type="button" class="sp-item" data-act="native" data-pr="share-native"><span>Share\u2026</span></button>` : ""}
        <div class="sp-status" role="status" aria-live="polite" data-pr="share-status"></div>
        <input class="sp-url" type="text" readonly hidden aria-label="Link to this result" data-pr="share-url">`;
      status = pop.querySelector('[data-pr="share-status"]');
      urlBox = pop.querySelector(".sp-url");
      pop.removeAttribute("data-draw-ms");
      pop.hidden = false;
      anchor.setAttribute?.("aria-expanded", "true");
      place();
      pop.querySelector(".sp-item")?.focus();
    },
    close,
    get isOpen() {
      return !!pop && !pop.hidden;
    },
  };
}
