// The #loading splash after the map is up, and what it says when the page cannot start.
import { BuildMissing } from "./coreFiles.js";

// How long a sign-in return keeps the splash for the Turn sheet before the map shows alone.
const SPLASH_CEILING_MS = 6000;

/**
 * A return from GitHub sign-in keeps the splash until the Turn sheet it opens is up (predict/index.js lifts it with
 * app.endSplash), so the map is never shown alone while the Turn's module and packet load. Any other load shows the map
 * at once. If the Turn has not lifted it by the ceiling (a request that hangs), the map shows alone, as it did before
 * the splash was held.
 */
export function holdSplash(app) {
  const splash = document.getElementById("loading");
  app.endSplash = () => splash.remove();
  if (/[?&](?:signin_error|signup_name)=/.test(location.search)) {
    splash.textContent = "Finishing sign-in…";
    setTimeout(app.endSplash, SPLASH_CEILING_MS);
  } else splash.remove();
}

/** The page could not start: say why on the splash. A missing build is told apart from any other failure. */
export function showBootError(err) {
  console.error(err);
  const el = document.getElementById("loading");
  if (!el) return;
  el.classList.add("error");
  el.textContent = err instanceof BuildMissing
    ? `Could not load the map data (${err.message}). Run "uv run python -m pipeline all" and serve web/ over HTTP.`
    : `The map could not start (${err.message}).`;
}
