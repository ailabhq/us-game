export const lockStampCron = "*/5 4-6 * * MON";
export const dispatchCron = "*/5 * * * *";

const repo = "ailabhq/us-game";
const defaultApi = "https://api.github.com";
const apiVersion = "2022-11-28";

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const monday = 1;

const prints = { workflow: "game-prints.yml", inputs: {} };
const lockCommit = { workflow: "game-lock.yml", inputs: { job: "commit" } };
const lockUpgrade = { workflow: "game-lock.yml", inputs: { job: "upgrade" } };
const turn = { workflow: "game-turn.yml", inputs: {} };
const watchdog = { workflow: "game-watchdog.yml", inputs: {} };

/**
 * The one schedule of the game workflows and their watchdog, in UTC. A row names the cron that carries it and when it
 * fires: `days` are getUTCDay numbers (absent means every day), `hours` and `minutes` are the slots of that cron. The
 * minutes sit on five-minute slots, apart from each other where the game-writer concurrency group would otherwise hold
 * two runs. The watchdog is outside that group and runs on a GitHub-hosted runner, so its :50 only has to be free.
 */
export const schedule = [
  { cron: dispatchCron, run: prints, hours: range(12, 16), minutes: [10, 25, 40, 55] },
  { cron: dispatchCron, run: prints, hours: [...range(0, 11), ...range(17, 23)], minutes: [10] },
  { cron: dispatchCron, run: lockUpgrade, hours: range(0, 23), minutes: [35] },
  { cron: dispatchCron, run: lockCommit, days: [monday], hours: range(4, 12), minutes: [0, 20, 40] },
  { cron: dispatchCron, run: turn, days: [monday], hours: range(4, 12), minutes: [5] },
  { cron: dispatchCron, run: watchdog, hours: range(0, 23), minutes: [50] },
];

/** The runs due for one cron tick: [{ workflow, inputs }]. */
export function dueRuns(cron, scheduledTime) {
  const at = new Date(scheduledTime);
  return schedule
    .filter(
      (row) =>
        row.cron === cron &&
        (row.days === undefined || row.days.includes(at.getUTCDay())) &&
        row.hours.includes(at.getUTCHours()) &&
        row.minutes.includes(at.getUTCMinutes()),
    )
    .map(({ run }) => run);
}

async function dispatchOne(env, { workflow, inputs }) {
  const base = (env.GITHUB_API_URL || defaultApi).replace(/\/$/, "");
  const response = await fetch(`${base}/repos/${repo}/actions/workflows/${workflow}/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "us-game-worker",
      "X-GitHub-Api-Version": apiVersion,
    },
    body: JSON.stringify({ ref: "main", inputs: { tick: "true", ...inputs } }),
  });
  if (response.status !== 204) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`${workflow} dispatch answered ${response.status}: ${detail}`);
  }
}

/** Dispatch every workflow due at this tick, each on its own. One that fails is logged and the rest still run; the run then throws, so the cron shows red and the workflow's next slot tries again. */
export async function dispatchDue(env, cron, scheduledTime) {
  const runs = dueRuns(cron, scheduledTime);
  if (runs.length === 0) return;
  if (!env.GITHUB_DISPATCH_TOKEN) {
    throw new Error(
      `GITHUB_DISPATCH_TOKEN is not set, so ${runs.map((run) => run.workflow).join(", ")} was not dispatched`,
    );
  }
  const failures = [];
  for (const run of runs) {
    try {
      await dispatchOne(env, run);
    } catch (error) {
      console.error(`dispatch: ${run.workflow} failed`, error);
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `${failures.length} of ${runs.length} dispatches failed. ${failures.map((error) => error.message).join("; ")}`,
    );
  }
}
