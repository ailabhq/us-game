import { errorStatuses } from "./errors.js";

export const workerPrefixes = ["/api/", "/auth/", "/t/", "/r/"];

export const sessionCookieName = "session";

export class HttpError extends Error {
  /** `status` must be the one errors.js gives `code`: a mismatch or an unlisted code is a bug, not an answer. */
  constructor(status, code, extra = {}) {
    const listed = errorStatuses[code];
    if (listed === undefined || listed !== status) {
      throw new Error(`error code ${code} answers ${listed ?? "no status"} in errors.js, not ${status}`);
    }
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** The HttpError for `code`, with the status errors.js gives it. */
export function fail(code, extra) {
  return new HttpError(errorStatuses[code], code, extra);
}

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

export function cookies(request) {
  const jar = new Map();
  for (const pair of (request.headers.get("Cookie") ?? "").split(";")) {
    const at = pair.indexOf("=");
    if (at > 0) jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
  }
  return jar;
}

export function setCookie(name, value, { path = "/", maxAge }) {
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

export function now(request, env) {
  const header = request.headers.get("X-Dev-Now");
  if (env.DEV_CLOCK !== "1" || header === null) return Date.now();
  const ms = Date.parse(header);
  if (Number.isNaN(ms)) throw fail("bad_dev_now");
  return ms;
}

export function iso(ms) {
  return new Date(ms).toISOString();
}

export async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw fail("bad_body");
  }
}

function checkCookieWrite(request) {
  if (safeMethods.has(request.method) || !cookies(request).has(sessionCookieName)) return;
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  const origin = request.headers.get("Origin");
  if (type !== "application/json" || origin !== new URL(request.url).origin) {
    throw fail("forbidden");
  }
}

function matchPath(pattern, pathname) {
  const want = pattern.split("/");
  const parts = pathname.split("/");
  if (want.length !== parts.length) return null;
  const params = {};
  for (const [i, segment] of want.entries()) {
    if (segment.startsWith(":") && parts[i]) params[segment.slice(1)] = parts[i];
    else if (segment !== parts[i]) return null;
  }
  return params;
}

function findRoute(routes, method, pathname) {
  for (const [key, handler] of Object.entries(routes)) {
    const [verb, pattern] = key.split(" ");
    const params = verb === method ? matchPath(pattern, pathname) : null;
    if (params) return { handler, params };
  }
  return null;
}

/** Run `handler`, turning an HttpError into its JSON answer and anything else into a 500 that logs the error. */
export async function answering(handler) {
  try {
    return await handler();
  } catch (error) {
    if (error instanceof HttpError) {
      return Response.json({ error: error.code, ...error.extra }, { status: error.status });
    }
    console.error(error);
    return Response.json({ error: "internal" }, { status: errorStatuses.internal });
  }
}

export function route(request, env, routes) {
  const { pathname } = new URL(request.url);
  const found = findRoute(routes, request.method, pathname);
  return answering(async () => {
    if (!found) throw fail("not_found");
    checkCookieWrite(request);
    return found.handler(request, env, found.params);
  });
}
