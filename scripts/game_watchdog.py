#!/usr/bin/env python3
"""Opens a GitHub issue when game-prints has had no successful run for too long, and closes it when one lands.

    python3 scripts/game_watchdog.py --repo ailabhq/us-game --threshold-hours 3

.github/workflows/game-watchdog.yml runs it hourly, on a GitHub-hosted runner, because it must not depend on the
self-hosted runner it watches. A run of game-prints that waits for an offline runner is cancelled when the next one
queues, so a dead runner makes cancelled runs and no failed ones, and scripts/game_failure_issue.py reports nothing.
This script reads the outcome instead: the newest run of game-prints with the conclusion success, whatever started it.

When that run finished more than the threshold ago, or there is none, it opens an issue titled
`game-prints: no successful run for <N>h` with the label needs-triage. While an issue with that title prefix is open
it adds a comment and opens nothing, so an outage that lasts a day is one issue with a comment per hour. When the
newest success is back inside the threshold and such an issue is open, it comments that the run recovered and closes it.

It reuses the API calls of scripts/game_failure_issue.py. GH_TOKEN is the token (issues: write, actions: read) and
GITHUB_API_URL the API root, https://api.github.com when unset.
"""

import argparse
import sys
import urllib.error
import urllib.parse
from collections import Counter
from datetime import datetime, timezone

from game_failure_issue import LABEL, api, open_issue

WORKFLOW = "game-prints"
TITLE_PREFIX = f"{WORKFLOW}: no successful run"
MAX_PAGES = 10


def parse_time(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00"))


def newest_success(repo: str) -> dict | None:
    runs = api("GET", f"/repos/{repo}/actions/workflows/{WORKFLOW}.yml/runs?status=success&per_page=1")["workflow_runs"]
    return runs[0] if runs else None


def conclusions_since(repo: str, success: dict | None) -> Counter:
    """How the runs after the success ended, by conclusion, or by status for a run that has not ended."""
    query = "per_page=100"
    if success:
        query += "&created=" + urllib.parse.quote(f">={success['created_at']}")
    counts: Counter = Counter()
    for page in range(1, MAX_PAGES + 1):
        runs = api("GET", f"/repos/{repo}/actions/workflows/{WORKFLOW}.yml/runs?{query}&page={page}")["workflow_runs"]
        counts.update(run["conclusion"] or run["status"] for run in runs if not success or run["id"] != success["id"])
        if len(runs) < 100:
            break
    return counts


def duration(age: float) -> str:
    minutes = int(age * 60)
    return f"{minutes // 60}h {minutes % 60:02d}m"


def report(age: float | None, threshold: float, success: dict | None, counts: Counter) -> str:
    if success:
        parts = [f"No successful run of `{WORKFLOW}` for {duration(age)}. The threshold is {threshold:g}h.", "",
                 f"Last success: {success['html_url']}, finished {success['updated_at']}."]
    else:
        parts = [f"`{WORKFLOW}` has no successful run on record. The threshold is {threshold:g}h.", ""]
    ended = ", ".join(f"{name} {count}" for name, count in counts.most_common())
    parts += [f"Runs since: {ended or 'none'}.", "",
              "A cancelled run means it waited for the runner and a newer run replaced it, so a pile of cancelled runs "
              "means the runner `john-usgame-1` is offline or stuck.",
              "",
              "```sh",
              "gh api repos/ailabhq/us-game/actions/runners --jq '.runners[] | [.name, .status, .busy]'",
              "```"]
    return "\n".join(parts) + "\n"


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--repo", required=True)
    ap.add_argument("--threshold-hours", type=float, default=3.0)
    a = ap.parse_args(argv)
    try:
        success = newest_success(a.repo)
        age = None
        if success:
            age = (datetime.now(timezone.utc) - parse_time(success["updated_at"])).total_seconds() / 3600
        number = open_issue(a.repo, lambda title: title.startswith(TITLE_PREFIX))
        if success and age <= a.threshold_hours:
            if number is None:
                print(f"{WORKFLOW}: last success {duration(age)} ago, inside {a.threshold_hours:g}h, nothing to report")
                return 0
            body = f"`{WORKFLOW}` recovered: {success['html_url']} finished {duration(age)} ago. Closing.\n"
            api("POST", f"/repos/{a.repo}/issues/{number}/comments", {"body": body})
            api("PATCH", f"/repos/{a.repo}/issues/{number}", {"state": "closed", "state_reason": "completed"})
            print(f"closed #{number}")
            return 0
        body = report(age, a.threshold_hours, success, conclusions_since(a.repo, success))
        if number is None:
            title = f"{TITLE_PREFIX} for {int(age)}h" if success else f"{TITLE_PREFIX} on record"
            created = api("POST", f"/repos/{a.repo}/issues", {"title": title, "body": body, "labels": [LABEL]})
            print(created["html_url"])
        else:
            api("POST", f"/repos/{a.repo}/issues/{number}/comments", {"body": body})
            print(f"commented on #{number}")
    except urllib.error.HTTPError as error:
        print(f"{error.code} {error.reason} from {error.url}: {error.read().decode('utf-8', 'replace')[:500]}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
