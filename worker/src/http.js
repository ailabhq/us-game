export const workerPrefixes = ["/api/", "/auth/", "/t/", "/r/"];

export const sessionCookieName = "session";

export class HttpError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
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
  if (Number.isNaN(ms)) throw new HttpError(422, "bad_dev_now");
  return ms;
}

export function iso(ms) {
  return new Date(ms).toISOString();
}

export async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(422, "bad_body");
  }
}

function checkCookieWrite(request) {
  if (safeMethods.has(request.method) || !cookies(request).has(sessionCookieName)) return;
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  const origin = request.headers.get("Origin");
  if (type !== "application/json" || origin !== new URL(request.url).origin) {
    throw new HttpError(403, "forbidden");
  }
}

export async function route(request, env, routes) {
  const { pathname } = new URL(request.url);
  const handler = routes[`${request.method} ${pathname}`];
  try {
    if (!handler) throw new HttpError(404, "not_found");
    checkCookieWrite(request);
    return await handler(request, env);
  } catch (error) {
    if (error instanceof HttpError) {
      return Response.json({ error: error.code, ...error.extra }, { status: error.status });
    }
    console.error(error);
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
