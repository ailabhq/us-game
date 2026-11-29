import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SITE_URL, siteLabel } from "../../app/share.js";
import { initHelp } from "../../app/help.js";
import { createDocument } from "./testkit.js";

const withLocation = (loc, fn) => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { value: loc, configurable: true });
  try {
    return fn();
  } finally {
    if (had) Object.defineProperty(globalThis, "location", had);
    else delete globalThis.location;
  }
};
const at = (url) => {
  const u = new URL(url);
  return { hostname: u.hostname, host: u.host, pathname: u.pathname, protocol: u.protocol };
};

test("a share image names the site that served it, and us-game on a local server", () => {
  assert.equal(SITE_URL, "", "a fixed address would print the wrong host on every other deployment");
  assert.equal(withLocation(at("https://game.ailab.to/"), siteLabel), "game.ailab.to");
  assert.equal(withLocation(at("https://www.example.org/play/index.html"), siteLabel), "example.org");
  assert.equal(withLocation(at("https://head.example.org:9710/"), siteLabel), "head.example.org:9710");
  for (const local of ["http://127.0.0.1:8787/", "http://localhost:9710/", "http://[::1]:8787/", "http://dev.test/"]) {
    assert.equal(withLocation(at(local), siteLabel), "us-game", local);
  }
});

test("the caption is the host alone on every page, never the route", () => {
  const uuid = "05e483ed-c322-440e-946a-1bd395e8b2fe";
  for (const path of ["/", "/index.html", `/r/${uuid}/2026-W50`, "/t/2026-W50", "/agents.md", "/?lens=gov#x"]) {
    assert.equal(withLocation(at(`https://game.ailab.to${path}`), siteLabel), "game.ailab.to", path);
    assert.equal(withLocation(at(`https://head.example.org:9710${path}`), siteLabel), "head.example.org:9710", path);
  }
  assert.equal(withLocation(at(`http://127.0.0.1:8787/r/${uuid}/2026-W50`), siteLabel), "us-game");
  assert.equal(withLocation({ hostname: "", host: "", pathname: "/r/x/y", protocol: "https:" }, siteLabel), "us-game");
});

test("the page's own tags name this fork and no address of usaciv's", () => {
  const html = readFileSync(new URL("../../../index.html", import.meta.url), "utf8");
  assert.ok(!html.includes("karpathy.ai"), "no social-card tag points at karpathy.ai");
  assert.match(html, /<link rel="canonical" href="https:\/\/game\.ailab\.to\/">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/game\.ailab\.to\/og-image\.png">/);
  assert.match(html, /<meta property="og:site_name" content="us-game">/);
});

test("the help panel, as a visitor opens it, links this fork's source and credits usaciv under the MIT licence", () => {
  const doc = createDocument();
  const modal = doc.createElement("div");
  modal.hidden = true;
  modal.setAttribute("id", "help");
  modal.append(Object.assign(doc.createElement("div"), { className: "help-card" }));
  doc.body.append(modal);
  doc.getElementById = (id) => (id === "help" ? modal : null);
  const had = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
  try {
    const help = initHelp();
    help.open();
    assert.equal(help.isOpen, true);
    const links = new Map(modal.querySelectorAll("a").map((a) => [a.textContent, a.getAttribute("href")]));
    assert.equal(links.get("ailabhq/us-game"), "https://github.com/ailabhq/us-game", "the source link names this fork");
    assert.equal(links.get("usaciv"), "https://karpathy.ai/usaciv/", "the credit links the project it forks");
    const foot = modal.querySelector(".help-foot").textContent.replace(/\s+/g, " ");
    assert.match(foot, /Andrej Karpathy/, "the author is named");
    assert.match(foot, /MIT/, "under its licence");
  } finally {
    if (had) Object.defineProperty(globalThis, "document", had);
    else delete globalThis.document;
  }
});
