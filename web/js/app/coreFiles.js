// How the page reads its core data files (docs/DATA_CONTRACTS.md, "Browser extension API", under Data). Both readers
// take `load(name)`, which answers {status: "ok" | "missing" | "failed", ...} (app/loader.js), and never see a 404 as
// anything but "missing".

/** The build has no such file: only a pipeline run fixes it. */
export class BuildMissing extends Error {
  constructor(names) {
    super(`${names.map((n) => `data/${n}.json`).join(", ")} ${names.length > 1 ? "are" : "is"} missing`);
    this.names = names;
  }
}

/**
 * Required files (`world`, `cities`, `nation`): the page cannot start without them. Resolves their values in the order
 * asked. A missing file throws BuildMissing. A failed request is not the build's fault, so it waits `pause(failures,
 * attempt)` and asks again; only the files that failed are asked again, because the loader keeps the others.
 * `failures` is [{name, error}].
 */
export async function loadRequired(load, names, pause) {
  for (let attempt = 0; ; attempt++) {
    const answers = await Promise.all(names.map(load));
    const missing = names.filter((_, i) => answers[i].status === "missing");
    if (missing.length) throw new BuildMissing(missing);
    const failures = names.map((name, i) => ({ name, error: answers[i].error })).filter((_, i) => answers[i].status === "failed");
    if (!failures.length) return answers.map((a) => a.value);
    await pause(failures, attempt);
  }
}

/** Milliseconds between asks for an optional file that failed: quick at first, then the last one forever. */
export const RETRY_MS = [5_000, 15_000, 30_000];

/**
 * Optional core files (`lenses`, `sources`, `resources`, `states`): the page starts without one that is missing or
 * failed. A missing file stays silent. A failed one is reported through `onFailed(name, error, attempts)` and asked
 * again after a back-off, or at once through `retry(name)`, until it answers; then `onLoaded(name, value | null)` hands
 * the page what it lacked (null when the answer turned out to be missing). One request per file is in flight at a time.
 * `stop()` ends it all: the page failed to start, and nothing it asks for would be used.
 */
export function createOptionalFiles({
  load, onFailed, onLoaded, retryMs = RETRY_MS, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  const failing = new Map(); // name -> {attempts, timer, asking}
  let stopped = false;

  async function ask(name, late) {
    const answer = await load(name);
    if (stopped) return null;
    if (answer.status !== "failed") {
      const had = failing.get(name);
      if (had) clearTimer(had.timer);
      failing.delete(name);
      const value = answer.status === "ok" ? answer.value ?? null : null;
      if (late) onLoaded(name, value);
      return value;
    }
    const entry = failing.get(name) ?? { attempts: 0, timer: 0, asking: false };
    entry.attempts++;
    entry.asking = false;
    entry.timer = setTimer(() => retry(name), retryMs[Math.min(entry.attempts, retryMs.length) - 1]);
    failing.set(name, entry);
    onFailed(name, answer.error, entry.attempts);
    return null;
  }

  function retry(name) {
    const entry = failing.get(name);
    if (!entry || entry.asking) return;
    clearTimer(entry.timer);
    entry.asking = true;
    ask(name, true);
  }

  return {
    /** Asks for every name now. Resolves `{name: value | null}`, null for a file that is missing or failed. */
    async start(names) {
      const values = await Promise.all(names.map((name) => ask(name, false)));
      return Object.fromEntries(names.map((name, i) => [name, values[i]]));
    },
    retry,
    failed: (name) => failing.has(name),
    stop() {
      stopped = true;
      for (const entry of failing.values()) clearTimer(entry.timer);
      failing.clear();
    },
  };
}
