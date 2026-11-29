import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workerPrefixes } from "../src/http.js";
import wranglerToml from "../wrangler.toml?raw";
import { call, origin, readSession, sessionCookie, sessionCount, signUp } from "./helpers.js";

async function s256(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function cookieValue(response, name) {
  return response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith(`${name}=`))
    ?.split(";")[0]
    .slice(name.length + 1);
}

async function startOauth(returnTo) {
  const response = await call(`/auth/github?return=${encodeURIComponent(returnTo)}`);
  const location = new URL(response.headers.get("Location"));
  const state = cookieValue(response, "oauth_state");
  const verifier = cookieValue(response, "oauth_verifier");
  return { response, location, state, verifier, cookie: `oauth_state=${state}; oauth_verifier=${verifier}` };
}

function mockGithub(user) {
  const calls = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    calls.push({ url: request.url, headers: request.headers, body: await request.text() });
    if (request.url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "gho_test", token_type: "bearer" });
    }
    if (request.url === "https://api.github.com/user") return Response.json(user);
    return new Response("unexpected", { status: 500 });
  });
  return calls;
}

afterEach(() => vi.restoreAllMocks());

describe("GitHub sign-in", () => {
  it("redirects to GitHub with client_id, a state carrying the return target and an S256 challenge", async () => {
    const { response, location, state, verifier } = await startOauth("/#turn=2026-W49&review");
    expect(response.status).toBe(302);
    expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(location.searchParams.get("client_id")).toBe("test-client-id");
    expect(location.searchParams.get("redirect_uri")).toBe("https://us-game.test/auth/github/callback");
    expect(location.searchParams.get("state")).toBe(state);
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("code_challenge")).toBe(await s256(verifier));
  });

  it("exchanges the code with the PKCE verifier, reads /user with a User-Agent and returns to the target", async () => {
    const { state, verifier, cookie } = await startOauth("/#turn=2026-W49&review");
    const calls = mockGithub({ id: 4101, login: "ada", name: "Ada Lovelace", created_at: "2015-03-01T00:00:00Z" });
    const response = await call(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`, { cookie });

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/?signup_name=Ada+Lovelace#turn=2026-W49&review");
    const exchange = JSON.parse(calls[0].body);
    expect(exchange).toMatchObject({ code: "abc", code_verifier: verifier, client_secret: "test-client-secret" });
    expect(calls[1].url).toBe("https://api.github.com/user");
    expect(calls[1].headers.get("User-Agent")).toBeTruthy();
    expect(calls[1].headers.get("Authorization")).toBe("Bearer gho_test");
    expect(await readSession(sessionCookie(response))).toEqual({ player: null, signed_in: true });
  });

  it("prefills only from the GitHub profile name, never the login", async () => {
    const { state, cookie } = await startOauth("/");
    mockGithub({ id: 4109, login: "octocat-login", name: null, created_at: "2015-03-01T00:00:00Z" });
    const response = await call(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`, { cookie });
    expect(response.headers.get("Location")).toBe("/");
    expect(sessionCookie(response)).toBeDefined();
  });

  describe("a callback that fails", () => {
    const survivingReturn = "/#turn=2026-W49&review";

    function mockFetch(handler) {
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => handler(new Request(input, init)));
    }

    function expectRefusal(response, reason, target = "/") {
      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("Location"), origin);
      expect(location.searchParams.get("signin_error")).toBe(reason);
      expect(location.pathname + location.hash).toBe(target);
      const cookies = response.headers.getSetCookie();
      for (const name of ["oauth_state", "oauth_verifier"]) {
        expect(cookies.find((cookie) => cookie.startsWith(`${name}=;`)), name).toContain("Max-Age=0");
      }
      expect(sessionCookie(response)).toBeUndefined();
    }

    it("sends a state that differs from the cookie's back to the sheet and does not trust the target in it", async () => {
      const { cookie } = await startOauth(survivingReturn);
      const calls = mockGithub({ id: 4102, login: "eve", created_at: "2015-03-01T00:00:00Z" });
      const response = await call("/auth/github/callback?code=abc&state=forged.%2F%23evil", { cookie });

      expectRefusal(response, "state_mismatch");
      expect(calls).toHaveLength(0);
      expect(await sessionCount(4102)).toBe(0);
    });

    it("treats a missing state, and a state with no cookie, the same way", async () => {
      const { state, cookie } = await startOauth(survivingReturn);
      expectRefusal(await call("/auth/github/callback?code=abc", { cookie }), "state_mismatch");
      expectRefusal(await call(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`), "state_mismatch");
    });

    it("sends a callback with no code back to the return target", async () => {
      const { state, cookie } = await startOauth(survivingReturn);
      const response = await call(`/auth/github/callback?state=${encodeURIComponent(state)}`, { cookie });
      expectRefusal(response, "bad_callback", survivingReturn);
    });

    it("passes the reason GitHub gives when the visitor denies access", async () => {
      const { state, cookie } = await startOauth(survivingReturn);
      const response = await call(`/auth/github/callback?error=access_denied&state=${encodeURIComponent(state)}`, { cookie });
      expectRefusal(response, "access_denied", survivingReturn);
    });

    it("sends the visitor back when GitHub refuses the code", async () => {
      const { state, cookie } = await startOauth(survivingReturn);
      mockFetch(() => Response.json({ error: "bad_verification_code" }));
      const response = await call(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`, { cookie });
      expectRefusal(response, "oauth_failed", survivingReturn);
    });

    it("sends the visitor back when GitHub refuses the token on /user", async () => {
      const { state, cookie } = await startOauth(survivingReturn);
      mockFetch((request) =>
        request.url === "https://github.com/login/oauth/access_token"
          ? Response.json({ access_token: "gho_test" })
          : new Response("nope", { status: 401 }),
      );
      const response = await call(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`, { cookie });
      expectRefusal(response, "oauth_failed", survivingReturn);
    });

    it("sends the visitor back when /user describes an account the game cannot use", async () => {
      const { state, cookie } = await startOauth(survivingReturn);
      mockGithub({ id: 0, login: "nobody", created_at: "2015-03-01T00:00:00Z" });
      const response = await call(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`, { cookie });
      expectRefusal(response, "bad_account", survivingReturn);
    });

    it("logs a failure it did not expect and still sends the visitor back", async () => {
      const { state, cookie } = await startOauth(survivingReturn);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      mockFetch(() => {
        throw new TypeError("network lost");
      });
      const response = await call(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`, { cookie });
      expectRefusal(response, "internal", survivingReturn);
      expect(logged).toHaveBeenCalledOnce();
    });

    it("sends the visitor back when the good GitHub account then fails to sign in", async () => {
      const { state, cookie } = await startOauth(survivingReturn);
      mockGithub({ id: 4110, login: "ada", name: "Ada Lovelace", created_at: "2015-03-01T00:00:00Z" });
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await call(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`, {
        cookie,
        env: { GITHUB_ID_SALT: undefined },
      });
      expectRefusal(response, "internal", survivingReturn);
      expect(logged).toHaveBeenCalledOnce();
      expect(await sessionCount(4110)).toBe(0);
    });
  });

  it("refuses an account younger than 90 days with its join date and stores nothing", async () => {
    const response = await call("/auth/dev?github_id=4103&created_at=2026-11-17T00:00:00Z&return=/", {
      headers: { "X-Dev-Now": "2026-11-27T00:00:00.000Z" },
    });

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("Location"), "https://us-game.test");
    expect(location.searchParams.get("signin_error")).toBe("account_too_new");
    expect(location.searchParams.get("joins_at")).toBe("2027-02-15T00:00:00.000Z");
    expect(sessionCookie(response)).toBeUndefined();
    expect(await sessionCount(4103)).toBe(0);
    const players = await env.DB.prepare("SELECT count(*) AS n FROM players WHERE github_id = 4103").first();
    expect(players.n).toBe(0);
  });

  it("accepts an account on the day it turns 90 days old", async () => {
    const response = await call("/auth/dev?github_id=4104&created_at=2026-08-29T00:00:00Z", {
      headers: { "X-Dev-Now": "2026-11-27T00:00:00.000Z" },
    });
    expect(response.headers.get("Location")).toBe("/");
    expect(sessionCookie(response)).toBeDefined();
  });

  it("refuses a GitHub id whose account was deleted, and keeps only a salted hash of it", async () => {
    const { cookie } = await signUp(4105, "Grace");
    expect((await call("/api/account", { method: "DELETE", cookie })).status).toBe(204);

    const response = await call("/auth/dev?github_id=4105&created_at=2020-01-01T00:00:00Z");
    expect(response.headers.get("Location")).toBe("/?signin_error=account_deleted");
    expect(sessionCookie(response)).toBeUndefined();
    const unsalted = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("4105"))),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    const { results } = await env.DB.prepare("SELECT github_id_hash FROM deleted_github_ids").all();
    expect(results.length).toBeGreaterThan(0);
    for (const { github_id_hash: hash } of results) {
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(hash).not.toBe(unsalted);
    }
  });

  it("serves the dev login only when DEV_AUTH is 1", async () => {
    const path = "/auth/dev?github_id=4106&created_at=2020-01-01T00:00:00Z";
    for (const DEV_AUTH of [undefined, "0", "true"]) {
      const response = await call(path, { env: { DEV_AUTH } });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not_found" });
    }
    expect(await sessionCount(4106)).toBe(0);
  });

  it("never sends the return target off the site", async () => {
    const targets = ["//evil.example/x", "https://evil.example/", "/\\evil.example", "/.//evil.example/x", "/./\\evil.example"];
    for (const target of targets) {
      const response = await call(
        `/auth/dev?github_id=4107&created_at=2020-01-01T00:00:00Z&return=${encodeURIComponent(target)}`,
      );
      expect(response.headers.get("Location"), target).toBe("/");
      const { state } = await startOauth(target);
      expect(decodeURIComponent(state.slice(state.indexOf(".") + 1)), target).toBe("/");
    }
  });

  it("ends the session on logout", async () => {
    const { cookie } = await signUp(4108, "Hopper");
    const response = await call("/auth/logout", { method: "POST", cookie });
    expect(response.status).toBe(204);
    expect(await readSession(cookie)).toEqual({ player: null });
  });
});

describe("Worker prefixes", () => {
  it("runs the Worker first on every prefix it routes, and on no other", () => {
    const listed = wranglerToml.match(/^run_worker_first = (\[.*\])$/m)[1];
    expect(JSON.parse(listed)).toEqual(workerPrefixes.map((prefix) => `${prefix}*`));
  });
});
