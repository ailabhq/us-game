import { env } from "cloudflare:test";
import worker from "../src/index.js";

export const origin = "https://us-game.test";
export const oldAccount = "2020-01-01T00:00:00Z";

export function call(path, { method = "GET", cookie, body, raw, headers = {}, env: overrides = {} } = {}) {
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
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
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

function devNow(at) {
  return at ? { "X-Dev-Now": at } : {};
}

export async function signIn(githubId, { createdAt = oldAccount, at } = {}) {
  const response = await call(`/auth/dev?github_id=${githubId}&created_at=${createdAt}`, { headers: devNow(at) });
  return sessionCookie(response);
}

export function register(cookie, displayName, { at } = {}) {
  return call("/api/players", { method: "POST", cookie, body: { display_name: displayName }, headers: devNow(at) });
}

export async function signUp(githubId, displayName, { at } = {}) {
  const cookie = await signIn(githubId, { at });
  const response = await register(cookie, displayName, { at });
  return { cookie, player: (await response.json()).player };
}

export async function readSession(cookie) {
  return (await call("/api/session", { cookie })).json();
}

export async function sessionCount(githubId) {
  const row = await env.DB.prepare("SELECT count(*) AS n FROM sessions WHERE github_id = ?").bind(githubId).first();
  return row.n;
}

export const operator = { Authorization: "Bearer test-ops-token" };

export function syncQuestions(questions, { at = "2026-12-01T12:00:00.000Z", headers = operator } = {}) {
  return call("/api/ops/questions", {
    method: "PUT",
    body: { questions },
    headers: { ...headers, "X-Dev-Now": at },
  });
}

export async function newAgent(cookie, name) {
  const response = await call("/api/agents", { method: "POST", cookie, body: { name, attested: true } });
  if (response.status !== 201) throw new Error(`creating Agent ${name} answered ${response.status}`);
  return response.json();
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
