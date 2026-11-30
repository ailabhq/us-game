#!/usr/bin/env python3
"""Opens a GitHub issue for a failed scheduled game run, or comments on the one already open for that workflow.

    python3 scripts/game_failure_issue.py --repo ailabhq/us-game --run-id 123 --workflow game-prints \\
        --run-url https://github.com/ailabhq/us-game/actions/runs/123 --event schedule --conclusion failure

.github/workflows/game-failure-issue.yml calls it when game-prints, game-lock or game-turn completes. It does nothing
unless the run failed and a schedule started it. The issue is titled by workflow, so a workflow that keeps failing
adds a comment per run to one issue instead of a new issue per run. Closing the issue ends the thread; the next
failure opens a new one. It needs `gh` on PATH with GH_TOKEN set (issues: write, actions: read).
"""

import argparse
import json
import subprocess
import sys

LABEL = "needs-triage"
TAIL_LINES = 25
TAIL_CHARS = 4000


def gh(*args: str) -> str:
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def failed_steps(repo: str, run_id: str) -> list[tuple[str, str]]:
    jobs = json.loads(gh("run", "view", run_id, "--repo", repo, "--json", "jobs"))["jobs"]
    found = []
    for job in jobs:
        if job["conclusion"] != "failure":
            continue
        step = next((s["name"] for s in job["steps"] if s["conclusion"] == "failure"), None)
        found.append((job["name"], step or "none: the job failed outside a step, such as a timeout"))
    return found


def log_tail(repo: str, run_id: str, steps: list[tuple[str, str]]) -> dict[tuple[str, str], str]:
    wanted = set(steps)
    lines: dict[tuple[str, str], list[str]] = {}
    for row in gh("run", "view", run_id, "--repo", repo, "--log-failed").splitlines():
        job, step, text = (row.split("\t", 2) + ["", ""])[:3]
        if (job, step) in wanted:
            lines.setdefault((job, step), []).append(text.split(" ", 1)[1] if " " in text else text)
    return {key: "\n".join(rows[-TAIL_LINES:])[-TAIL_CHARS:].replace("```", "'''") for key, rows in lines.items()}


def report(workflow: str, run_url: str, steps: list[tuple[str, str]], tails: dict[tuple[str, str], str]) -> str:
    parts = [f"A scheduled run of `{workflow}` failed: {run_url}", ""]
    for job, step in steps or [("unknown", "none: no job of the run reads failed")]:
        parts.append(f"Job `{job}`, failing step: `{step}`")
        if (job, step) in tails:
            parts += ["", "```", tails[(job, step)], "```"]
        parts.append("")
    return "\n".join(parts).rstrip() + "\n"


def open_issue(repo: str, title: str) -> int | None:
    issues = json.loads(gh("issue", "list", "--repo", repo, "--state", "open", "--limit", "1000", "--json", "number,title"))
    return next((i["number"] for i in issues if i["title"] == title), None)


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    for name in ("repo", "run-id", "workflow", "run-url", "event", "conclusion"):
        ap.add_argument(f"--{name}", required=True)
    a = ap.parse_args(argv)
    if a.conclusion != "failure" or a.event != "schedule":
        print(f"{a.workflow}: run {a.run_id} is {a.conclusion} from {a.event}, nothing to report")
        return 0
    steps = failed_steps(a.repo, a.run_id)
    body = report(a.workflow, a.run_url, steps, log_tail(a.repo, a.run_id, steps) if steps else {})
    title = f"{a.workflow}: scheduled run failed"
    number = open_issue(a.repo, title)
    if number is None:
        print(gh("issue", "create", "--repo", a.repo, "--title", title, "--label", LABEL, "--body", body).strip())
    else:
        gh("issue", "comment", str(number), "--repo", a.repo, "--body", body)
        print(f"commented on #{number}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
