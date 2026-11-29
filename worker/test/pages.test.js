import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index.js";
import { AFTER_PRINT, BEFORE_PRINT, NOW, WEEK_PLAYER as P, weekFiles } from "../../web/js/ext/predict/testkit.js";
import { call, origin } from "./helpers.js";

const at = (ms) => new Date(ms).toISOString();
const BEFORE_LOCK = at(NOW);
const OH = "EIA-OH/2026-12-07";
const BOSTON = "EIA-BOSTON/2026-12-07";

/** An ASSETS binding that serves `files` under /data/game/ and the real index.html for everything else. */
function assets(files) {
  return {
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (!path.startsWith("/data/game/")) return env.ASSETS.fetch(request);
      const doc = files[path.slice("/data/game/".length)];
      return Promise.resolve(doc === undefined ? new Response("missing", { status: 404 }) : Response.json(doc));
    },
  };
}

function served(files = weekFiles()) {
  return {
    "turns/2026-W50/packet.json": files.packet,
    "turns/2026-W50/scores.json": files.scores,
    "league.json": files.league,
  };
}

async function get(path, { now = at(AFTER_PRINT), files = weekFiles(), method = "GET", url = origin } = {}) {
  const request = new Request(url + path, { method, headers: { "X-Dev-Now": now } });
  const response = await worker.fetch(request, { ...env, ASSETS: assets(served(files)) });
  return { response, html: method === "HEAD" ? "" : await response.text() };
}

function og(html, key, attr = "property") {
  const found = new RegExp(`<meta[^>]*${attr}="${key}"[^>]*content="([^"]*)"`).exec(html);
  return found ? found[1].replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&") : null;
}

const canonical = (html) => /<link[^>]*rel="canonical"[^>]*href="([^"]*)"/.exec(html)?.[1] ?? null;

describe("the app's page for a path link", () => {
  it("serves index.html with <base href=\"/\"> ahead of every relative path", async () => {
    const { response, html } = await get(`/r/${P.ada}/2026-W50`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toMatch(/^text\/html/);
    const base = html.indexOf('<base href="/">');
    expect(base).toBeGreaterThan(-1);
    expect(base).toBeGreaterThan(html.indexOf("<head"));
    expect(base).toBeLessThan(html.indexOf('href="css/style.css"'));
    expect(base).toBeLessThan(html.indexOf('src="js/main.js"'));
    expect(html.match(/<base /g)).toHaveLength(1);
  });

  it("rewrites og:title to the Player's Points and Title for a settled result", async () => {
    const { html } = await get(`/r/${P.ada}/2026-W50`);
    expect(og(html, "og:title")).toBe("Ada +26 pts on Turn 2026-W50 \u00b7 Warlord");
    expect(og(html, "og:description")).toBe("2 of 3 settled \u00b7 ranges caught 1 of 2. Forecast the next Turn before it locks.");
    expect(og(html, "twitter:title", "name")).toBe("Ada +26 pts on Turn 2026-W50 \u00b7 Warlord");
    expect(og(html, "og:image")).toMatch(/og-image\.png$/);
  });

  it("derives the canonical URL and og:url from the request, never from a fixed host", async () => {
    for (const host of ["https://us-game.test", "https://game.example.com", "http://127.0.0.1:9901"]) {
      const { html } = await get(`/r/${P.ada}/2026-W50`, { url: host });
      expect(canonical(html)).toBe(`${host}/r/${P.ada}/2026-W50`);
      expect(og(html, "og:url")).toBe(`${host}/r/${P.ada}/2026-W50`);
    }
    const { html } = await get(`/r/${P.ada}/2026-W50`);
    expect(html).not.toContain('rel="canonical" href="https://karpathy.ai');
  });

  it("names an Agent's owner, marks an Excluded Player and shows a deleted account as anonymous", async () => {
    const files = weekFiles();
    files.league.players.find((p) => p.id === P.bea).excluded = true;
    files.league.players.find((p) => p.id === P.ada).name = "Deleted player 11111111-aaaa";
    expect(og((await get(`/r/${P.bot}/2026-W50`, { files })).html, "og:description")).toMatch(/^Agent of Ada\. 2 of 3 settled/);
    expect(og((await get(`/r/${P.bea}/2026-W50`, { files })).html, "og:title")).toBe("Bea \u221210 pts on Turn 2026-W50 \u00b7 excluded");
    expect(og((await get(`/r/${P.ada}/2026-W50`, { files })).html, "og:title")).toBe("An anonymous Player +26 pts on Turn 2026-W50 \u00b7 Warlord");
  });

  it("shows an Agent whose owner deleted their account as the Agent of an anonymous Player, as the cards do", async () => {
    const files = weekFiles();
    files.league.players.find((p) => p.id === P.bot).owner = "Deleted player 11111111-aaaa-bbbb-cccc-222222222222";
    const { html } = await get(`/r/${P.bot}/2026-W50`, { files });
    expect(og(html, "og:description")).toMatch(/^Agent of anonymous Player\. 2 of 3 settled/);
    expect(html).not.toMatch(/Deleted player/i);
  });

  it("writes the same text to twitter:description as to og:description", async () => {
    const { html } = await get(`/r/${P.ada}/2026-W50`);
    expect(og(html, "twitter:description", "name")).toBe("2 of 3 settled \u00b7 ranges caught 1 of 2. Forecast the next Turn before it locks.");
    expect(og(html, "twitter:description", "name")).toBe(og(html, "og:description"));
  });

  it("is never cached: a preview read before a Release must not outlive it", async () => {
    for (const path of ["/t/2026-W50", `/r/${P.ada}/2026-W50`]) {
      expect((await get(path)).response.headers.get("Cache-Control")).toBe("no-cache");
    }
  });

  it("says a Void Question is void on both Question links, as the app and the cards do, whatever its Release time", async () => {
    const files = weekFiles();
    const row = files.scores.questions.find((r) => r.id === "DOL-AR/2026-12-05");
    row.status = "void";
    row.void = "BLS did not publish";
    for (const now of [at(AFTER_PRINT), "2026-12-20T05:00:00.000Z"]) {
      const turn = await get("/t/2026-W50/DOL-AR/2026-12-05", { now, files });
      expect(og(turn.html, "og:description")).toBe("Void \u00b7 nobody scores on it. BLS did not publish.");
      expect(og(turn.html, "twitter:description", "name")).toBe("Void \u00b7 nobody scores on it. BLS did not publish.");
      const mine = await get(`/r/${P.bea}/2026-W50/DOL-AR/2026-12-05`, { now, files });
      expect(og(mine.html, "og:description")).toBe("Void \u00b7 nobody scores on it. BLS did not publish.");
      expect(mine.html).not.toContain("is due");
    }
    delete row.void;
    const bare = await get("/t/2026-W50/DOL-AR/2026-12-05", { files });
    expect(og(bare.html, "og:description")).toBe("Void \u00b7 nobody scores on it.");
  });

  it("clips the preview text to 200 units and never in the middle of a surrogate pair", async () => {
    const emoji = weekFiles();
    emoji.league.players.find((p) => p.id === P.ada).name = "\u{1F600}".repeat(150);
    const { response, html } = await get(`/r/${P.ada}/2026-W50`, { files: emoji });
    expect(response.status).toBe(200);
    expect(html.trimEnd().endsWith("</html>")).toBe(true);
    const title = og(html, "og:title");
    expect(title).toBe(`${"\u{1F600}".repeat(99)}\u2026`);
    expect(title.toWellFormed()).toBe(title);
    const long = weekFiles();
    long.league.players.find((p) => p.id === P.ada).name = "A".repeat(10000);
    const { html: page } = await get(`/r/${P.ada}/2026-W50`, { files: long });
    expect(og(page, "og:title")).toBe(`${"A".repeat(199)}\u2026`);
    expect(og(page, "twitter:title", "name")).toBe(`${"A".repeat(199)}\u2026`);
    const owner = weekFiles();
    owner.league.players.find((p) => p.id === P.bot).owner = "A".repeat(10000);
    const { html: agent } = await get(`/r/${P.bot}/2026-W50`, { files: owner });
    expect(og(agent, "og:description")).toBe(`Agent of ${"A".repeat(190)}\u2026`);
    expect(og(agent, "twitter:description", "name")).toBe(og(agent, "og:description"));
  });

  it("escapes a Player's name in the attribute it lands in", async () => {
    const hostile = 'Eve <b>"x"</b> & co';
    const files = weekFiles();
    files.league.players.find((p) => p.id === P.ada).name = hostile;
    const { html } = await get(`/r/${P.ada}/2026-W50`, { files });
    expect(og(html, "og:title")).toBe(`${hostile} +26 pts on Turn 2026-W50 \u00b7 Warlord`);
    expect(html).not.toContain('content="Eve <b>"x"');
    const breakout = weekFiles();
    breakout.league.players.find((p) => p.id === P.ada).name = '"><script>window.__xss=1</script><meta x="';
    const out = await get(`/r/${P.ada}/2026-W50`, { files: breakout });
    const outsideAttributes = out.html.replace(/="[^"]*"/g, '=""');
    expect(outsideAttributes).not.toContain("__xss");
    expect(og(out.html, "og:title")).toBe('"><script>window.__xss=1</script><meta x=" +26 pts on Turn 2026-W50 \u00b7 Warlord');
  });

  it("reads no Print before its Release, as the app does", async () => {
    const { html } = await get(`/r/${P.ada}/2026-W50`, { now: at(BEFORE_PRINT) });
    expect(og(html, "og:title")).toBe("Ada \u00b7 Turn 2026-W50");
    expect(og(html, "og:description")).toMatch(/^0 of 3 settled/);
    expect(html).not.toMatch(/pts/);
    const question = await get(`/r/${P.ada}/2026-W50/${BOSTON}`, { now: at(BEFORE_PRINT) });
    expect(og(question.html, "og:description")).toBe("The Print is due Tue 8 Dec 10:00 ET.");
    expect(question.html).not.toContain("$3.000");
  });

  it("answers a Question link after the Lock with the Print and the Player's result", async () => {
    const turn = await get(`/t/2026-W50/${BOSTON}`);
    expect(og(turn.html, "og:title")).toBe("Regular gasoline price in Boston metro, the week ending Mon 7 Dec 2026 \u00b7 Turn 2026-W50");
    expect(og(turn.html, "og:description")).toBe("Print $3.000 \u00b7 Naive $3.100 \u00b7 Spread $3.000 to $3.250.");
    const mine = await get(`/r/${P.ada}/2026-W50/${BOSTON}`);
    expect(og(mine.html, "og:title")).toBe("Ada \u221215 pts on Regular gasoline price in Boston metro, the week ending Mon 7 Dec 2026");
    expect(og(mine.html, "og:description")).toMatch(/^\u221215 pts, range caught the Print\. Print \$3\.000/);
    const skipped = await get(`/r/${P.bea}/2026-W50/${BOSTON}`);
    expect(og(skipped.html, "og:title")).toMatch(/^Bea 0 pts on /);
    expect(og(skipped.html, "og:description")).toMatch(/^skipped, counted as Naive\./);
  });

  it("names the Turn's top Player on a Turn link after the Lock", async () => {
    const { html } = await get("/t/2026-W50");
    expect(og(html, "og:title")).toBe("Release week \u00b7 Turn 2026-W50");
    expect(og(html, "og:description")).toBe("2 of 3 settled. Top Player Bot +60 pts. Forecast the next Turn before it locks.");
  });

  it("leaves an Excluded Player out of the Turn's top Player", async () => {
    const files = weekFiles();
    files.league.players.find((p) => p.id === P.bot).excluded = true;
    const { html } = await get("/t/2026-W50", { files });
    expect(og(html, "og:description")).not.toContain("Bot");
    expect(og(html, "og:description")).toMatch(/Top Player Ada \+26 pts\./);
  });

  it("reads league.json only for a link that names a Player, and no score file before the Lock", async () => {
    const seen = [];
    const read = async (path, now) => {
      seen.length = 0;
      const backing = assets(served());
      const counting = { fetch: (request) => (seen.push(new URL(request.url).pathname), backing.fetch(request)) };
      const request = new Request(origin + path, { headers: { "X-Dev-Now": now } });
      expect((await worker.fetch(request, { ...env, ASSETS: counting })).status).toBe(200);
      return seen.filter((p) => p.endsWith(".json")).map((p) => p.slice("/data/game/".length));
    };
    expect(await read(`/t/2026-W50/${BOSTON}`, at(AFTER_PRINT))).toEqual(["turns/2026-W50/packet.json", "turns/2026-W50/scores.json"]);
    expect(await read("/t/2026-W50", at(AFTER_PRINT))).toContain("league.json");
    expect(await read(`/r/${P.ada}/2026-W50`, at(AFTER_PRINT))).toContain("league.json");
    expect(await read("/t/2026-W50", BEFORE_LOCK)).toEqual(["turns/2026-W50/packet.json"]);
  });
});

describe("a link before the Lock", () => {
  it("carries no value, no Player and no sign of whether the sharer forecast", async () => {
    for (const path of ["/t/2026-W50", `/t/2026-W50/${OH}`]) {
      const { response, html } = await get(path, { now: BEFORE_LOCK });
      expect(response.status).toBe(200);
      const text = `${og(html, "og:title")} | ${og(html, "og:description")}`;
      expect(text).toMatch(/Turn 2026-W50/);
      expect(text).toMatch(/Locks Mon 7 Dec 00:00 ET/);
      expect(text).not.toMatch(/pts|Print|Naive \$|\$|\d\.\d/);
      for (const name of ["Ada", "Bot", "Bea"]) expect(text).not.toContain(name);
    }
  });

  it("has no /r/ page at all: 404 for every /r/ path before the Lock", async () => {
    for (const path of [`/r/${P.ada}/2026-W50`, `/r/${P.ada}/2026-W50/${OH}`]) {
      const { response, html } = await get(path, { now: BEFORE_LOCK });
      expect(response.status).toBe(404);
      expect(JSON.parse(html)).toEqual({ error: "not_found" });
      expect(html).not.toContain("<base");
    }
  });

  it("is the Lock to the millisecond: one tick before is 404 and the Lock itself is a page", async () => {
    const lock = Date.parse(weekFiles().packet.lock_at);
    expect((await get(`/r/${P.ada}/2026-W50`, { now: at(lock - 1) })).response.status).toBe(404);
    expect((await get(`/r/${P.ada}/2026-W50`, { now: at(lock) })).response.status).toBe(200);
  });
});

describe("paths that are not links", () => {
  it("answers 404 for an unknown Turn, Player or Question and for a malformed path", async () => {
    const paths = [
      "/t/2026-W49", "/t/not-a-turn", "/t/", "/t", `/r/nobody/2026-W50`, `/r/${P.ada}/2026-W49`, `/r/${P.ada}`, "/r/", "/r/constructor/2026-W50", "/r/__proto__/2026-W50", `/r/toString/2026-W50/${OH}`,
      "/t/2026-W50/EIA-NOPE/2026-12-07", "/t/2026-W50/%E0%A4%A", "/t/2026-W50/EIA-OH", `/r/${P.ada}/2026-W50/${OH}/extra`, "/t/2026-W50/..%2F..%2Fapi",
    ];
    for (const path of paths) expect((await get(path)).response.status, path).toBe(404);
  });

  it("never reads a file outside the Turn it names, whatever the path says", async () => {
    for (const path of ["/t/2026-W50%2F..%2F2026-W49", "/t/2026-W50x", `/r/${P.ada}/2026-W50%2F..%2F..%2Fleague.json`, "/t/..%2F..%2Fapi%2Fsession"]) {
      const seen = [];
      const backing = assets(served());
      const counting = { fetch: (request) => (seen.push(new URL(request.url).pathname), backing.fetch(request)) };
      const request = new Request(origin + path, { headers: { "X-Dev-Now": at(AFTER_PRINT) } });
      expect((await worker.fetch(request, { ...env, ASSETS: counting })).status, path).toBe(404);
      expect(seen, path).toEqual([]);
    }
  });

  it("serves HEAD and refuses a write", async () => {
    expect((await get("/t/2026-W50", { method: "HEAD" })).response.status).toBe(200);
    const post = new Request(`${origin}/t/2026-W50`, { method: "POST", headers: { "X-Dev-Now": at(AFTER_PRINT) } });
    expect((await worker.fetch(post, { ...env, ASSETS: assets(served()) })).status).toBe(404);
  });

  it("still serves a link whose score files are damaged, without a preview rewrite", async () => {
    const files = weekFiles();
    files.scores = { questions: "not a list" };
    const { response, html } = await get("/t/2026-W50", { files });
    expect(response.status).toBe(200);
    expect(html).toContain('<base href="/">');
    expect(og(html, "og:title")).toBe("us-game: forecast the next U.S. statistics");
  });

  it("leaves the API routes alone", async () => {
    expect((await call("/api/session")).status).toBe(200);
    expect((await call("/api/nothing")).status).toBe(404);
  });
});
