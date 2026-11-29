import { HttpError, cookies, iso, now, setCookie } from "./http.js";
import { base64url, endSession, endSessionCookie, hex, randomToken, sha256, startSession } from "./session.js";

const minAccountAgeMs = 90 * 86400 * 1000;
const oauthCookiePath = "/auth/github";
const oauthMaxAge = 600;
const userAgent = "us-game";
const encoder = new TextEncoder();

export async function githubIdHash(env, githubId) {
  if (!env.GITHUB_ID_SALT) throw new Error("GITHUB_ID_SALT is not set");
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(env.GITHUB_ID_SALT),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(String(githubId))));
}

function returnTarget(raw, origin) {
  if (!raw?.startsWith("/")) return "/";
  const url = new URL(raw, origin);
  const target = url.pathname + url.search + url.hash;
  return url.origin === origin && !/^\/[/\\]/.test(target) ? target : "/";
}

function withQuery(target, params, origin) {
  const url = new URL(target, origin);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.pathname + url.search + url.hash;
}

function redirect(location, setCookies) {
  const headers = new Headers({ Location: location });
  for (const cookie of setCookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers });
}

const clearOauthCookies = [
  setCookie("oauth_state", "", { path: oauthCookiePath, maxAge: 0 }),
  setCookie("oauth_verifier", "", { path: oauthCookiePath, maxAge: 0 }),
];

function parseAccount(githubId, createdAt, name) {
  const id = Number(githubId);
  const createdMs = Date.parse(createdAt);
  if (!Number.isSafeInteger(id) || id <= 0 || Number.isNaN(createdMs)) {
    throw new HttpError(422, "bad_account");
  }
  return { githubId: id, createdMs, name: name || null };
}

async function signIn(env, nowMs, account, target, origin) {
  const joinsMs = account.createdMs + minAccountAgeMs;
  if (nowMs < joinsMs) {
    const refusal = { signin_error: "account_too_new", joins_at: iso(joinsMs) };
    return redirect(withQuery(target, refusal, origin), clearOauthCookies);
  }
  const player = await env.DB.prepare("SELECT 1 FROM players WHERE github_id = ?").bind(account.githubId).first();
  const sessionCookie = await startSession(env, account.githubId, nowMs);
  if (!sessionCookie) {
    return redirect(withQuery(target, { signin_error: "account_deleted" }, origin), clearOauthCookies);
  }
  const prefill = player || !account.name ? {} : { signup_name: account.name };
  return redirect(withQuery(target, prefill, origin), [sessionCookie, ...clearOauthCookies]);
}

async function startGithubSignIn(request, env) {
  const url = new URL(request.url);
  const target = returnTarget(url.searchParams.get("return"), url.origin);
  const state = `${randomToken(16)}.${encodeURIComponent(target)}`;
  const verifier = randomToken(32);
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.search = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: `${url.origin}/auth/github/callback`,
    state,
    code_challenge: base64url(await sha256(verifier)),
    code_challenge_method: "S256",
  });
  return redirect(authorize.href, [
    setCookie("oauth_state", state, { path: oauthCookiePath, maxAge: oauthMaxAge }),
    setCookie("oauth_verifier", verifier, { path: oauthCookiePath, maxAge: oauthMaxAge }),
  ]);
}

async function githubAccount(env, code, verifier, redirectUri) {
  const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": userAgent },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    }),
  });
  const { access_token: accessToken } = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !accessToken) throw new HttpError(403, "oauth_failed");
  const userResponse = await fetch("https://api.github.com/user", {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${accessToken}`,
      "User-Agent": userAgent,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!userResponse.ok) throw new HttpError(403, "oauth_failed");
  const user = await userResponse.json();
  return parseAccount(user.id, user.created_at, user.name);
}

function refuse(target, reason, origin) {
  return redirect(withQuery(target, { signin_error: reason }, origin), clearOauthCookies);
}

// The browser navigated here from GitHub, so every failure answers a redirect the sheet can show, never JSON. Until the
// state is checked the return target is not trusted, and the browser goes to "/".
async function finishGithubSignIn(request, env) {
  const url = new URL(request.url);
  const jar = cookies(request);
  const state = url.searchParams.get("state");
  let target = "/";
  try {
    if (!state || state !== jar.get("oauth_state")) throw new HttpError(403, "state_mismatch");
    target = returnTarget(decodeURIComponent(state.slice(state.indexOf(".") + 1)), url.origin);
    const denied = url.searchParams.get("error");
    if (denied) return refuse(target, denied, url.origin);
    const code = url.searchParams.get("code");
    if (!code) throw new HttpError(422, "bad_callback");
    const account = await githubAccount(env, code, jar.get("oauth_verifier"), `${url.origin}${url.pathname}`);
    return await signIn(env, now(request, env), account, target, url.origin);
  } catch (error) {
    if (!(error instanceof HttpError)) console.error(error);
    return refuse(target, error instanceof HttpError ? error.code : "internal", url.origin);
  }
}

async function devSignIn(request, env) {
  if (env.DEV_AUTH !== "1") throw new HttpError(404, "not_found");
  const url = new URL(request.url);
  const query = url.searchParams;
  const account = parseAccount(query.get("github_id"), query.get("created_at"), query.get("name"));
  const target = returnTarget(query.get("return"), url.origin);
  return signIn(env, now(request, env), account, target, url.origin);
}

async function signOut(request, env) {
  await endSession(request, env);
  return new Response(null, { status: 204, headers: { "Set-Cookie": endSessionCookie() } });
}

export const authRoutes = {
  "GET /auth/github": startGithubSignIn,
  "GET /auth/github/callback": finishGithubSignIn,
  "GET /auth/dev": devSignIn,
  "POST /auth/logout": signOut,
};
