import { accountRoutes } from "./account.js";
import { agentRoutes } from "./agents.js";
import { authRoutes } from "./auth.js";
import { forecastRoutes } from "./forecasts.js";
import { route, workerPrefixes } from "./http.js";
import { lockRoutes, stampLocks } from "./locks.js";
import { opsRoutes } from "./ops.js";
import { playerRoutes } from "./players.js";

const routes = {
  ...authRoutes,
  ...playerRoutes,
  ...accountRoutes,
  ...agentRoutes,
  ...forecastRoutes,
  ...lockRoutes,
  ...opsRoutes,
};

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (workerPrefixes.some((prefix) => pathname.startsWith(prefix))) {
      return route(request, env, routes);
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(controller, env) {
    await stampLocks(env, controller.scheduledTime);
  },
};
