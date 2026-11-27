const workerPrefixes = ["/api/", "/auth/", "/t/", "/r/"];

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (workerPrefixes.some((prefix) => pathname.startsWith(prefix))) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    return env.ASSETS.fetch(request);
  },
};
