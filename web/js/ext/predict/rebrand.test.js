import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SITE_URL, siteLabel } from "../../app/share.js";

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
  assert.equal(withLocation(at("https://www.example.org/play/index.html"), siteLabel), "example.org/play");
  for (const local of ["http://127.0.0.1:8787/", "http://localhost:9710/", "http://[::1]:8787/", "http://dev.test/"]) {
    assert.equal(withLocation(at(local), siteLabel), "us-game", local);
  }
});

test("the page's own tags name this fork and no address of usaciv's", () => {
  const html = readFileSync(new URL("../../../index.html", import.meta.url), "utf8");
  assert.ok(!html.includes("karpathy.ai"), "no social-card tag points at karpathy.ai");
  assert.match(html, /<link rel="canonical" href="https:\/\/game\.ailab\.to\/">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/game\.ailab\.to\/og-image\.png">/);
  assert.match(html, /<meta property="og:site_name" content="us-game">/);
  const help = readFileSync(new URL("../../app/help.js", import.meta.url), "utf8");
  assert.ok(help.includes("https://github.com/ailabhq/us-game"), "the help dialog links the fork's source");
  assert.ok(/usaciv<\/a> by Andrej Karpathy, used under the MIT licence/.test(help), "and credits usaciv under MIT");
});
