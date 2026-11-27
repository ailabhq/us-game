import { env } from "cloudflare:test";
import worker from "../src/index.js";

export const origin = "https://us-game.test";
export const oldAccount = "2020-01-01T00:00:00Z";

export function call(path, { method = "GET", cookie, body, headers = {}, env: overrides = {} } = {}) {
  const sent = new Headers();
  if (method !== "GET") {
    sent.set("Content-Type", "application/json");
    sent.set("Origin", origin);
  }
  if (cookie) sent.set("Cookie", cookie);
  for (const [name, value] of Object.entries(headers)) {
    if (value === null) sent.delete(name);
    else sent.set(name, value);
  }
  const request = new Request(origin + path, {
    method,
    headers: sent,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  return worker.fetch(request, { ...env, ...overrides });
}

export function sessionCookie(response) {
  return response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("session=") && !cookie.includes("Max-Age=0"))
    ?.split(";")[0];
}

export async function signIn(githubId, createdAt = oldAccount) {
  const response = await call(`/auth/dev?github_id=${githubId}&created_at=${createdAt}`);
  return sessionCookie(response);
}

export function register(cookie, displayName) {
  return call("/api/players", { method: "POST", cookie, body: { display_name: displayName } });
}

export async function signUp(githubId, displayName) {
  const cookie = await signIn(githubId);
  const response = await register(cookie, displayName);
  return { cookie, player: (await response.json()).player };
}

export async function readSession(cookie) {
  return (await call("/api/session", { cookie })).json();
}

export async function sessionCount(githubId) {
  const row = await env.DB.prepare("SELECT count(*) AS n FROM sessions WHERE github_id = ?").bind(githubId).first();
  return row.n;
}
