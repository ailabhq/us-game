#!/usr/bin/env python3
"""Opens a GitHub issue for a failed scheduled or tick game run, or comments on the one already open for that workflow.

    python3 scripts/game_failure_issue.py --repo ailabhq/us-game --run-id 123 --workflow game-prints \\
        --run-url https://github.com/ailabhq/us-game/actions/runs/123 --event schedule --conclusion failure

.github/workflows/game-failure-issue.yml calls it when game-prints, game-lock or game-turn completes. It does nothing
unless the run failed and either a schedule started it or the Worker's cron dispatched it as a tick. A tick is a
`workflow_dispatch` run whose title, the run's display_title passed as --title, is `<workflow> tick`; the workflows set
that title from their `tick` input. A dispatch by a person has another title and reports
nothing. The issue is titled by workflow, so a workflow that keeps failing adds a comment per run to one issue instead
of a new issue per run. Closing the issue ends the thread; the next failure opens a new one.

It talks to the REST API with the standard library, because the runner has no `gh`. GH_TOKEN is the token
(issues: write, actions: read) and GITHUB_API_URL the API root, https://api.github.com when unset. The job log is a
redirect to a blob URL, which is fetched without the token.
"""

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from collections.abc import Callable

LABEL = "needs-triage"
TAIL_LINES = 25
TAIL_CHARS = 4000
TIMESTAMP = re.compile(r"^\ufeff?\S+Z ")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def call(method: str, path: str, body: dict | None = None):
    root = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
    request = urllib.request.Request(
        root + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            "Authorization": f"Bearer {os.environ['GH_TOKEN']}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "us-game-failure-issue",
        },
    )
    return OPENER.open(request, timeout=30)


def api(method: str, path: str, body: dict | None = None):
    with call(method, path, body) as response:
        return json.loads(response.read() or "null")


def job_log(repo: str, job_id: int) -> str:
    try:
        with call("GET", f"/repos/{repo}/actions/jobs/{job_id}/logs") as response:
            return response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as redirect:
        location = redirect.headers.get("Location")
        if redirect.code != 302 or not location:
            raise
    with urllib.request.urlopen(location, timeout=60) as blob:
        return blob.read().decode("utf-8", "replace")


def failed_jobs(repo: str, run_id: str) -> list[dict]:
    jobs = api("GET", f"/repos/{repo}/actions/runs/{run_id}/jobs?per_page=100")["jobs"]
    found = []
    for job in jobs:
        if job["conclusion"] != "failure":
            continue
        step = next((s["name"] for s in job["steps"] if s["conclusion"] == "failure"), None)
        found.append({"id": job["id"], "name": job["name"],
                      "step": step or "none: the job failed outside a step, such as a timeout"})
    return found


def tail_of(log: str) -> str:
    """The end of the first failed step: the lines before its `Process completed with exit code`, back to the
    `##[endgroup]` that closes the echo of its command. Empty when the log holds no such marker."""
    rows = [TIMESTAMP.sub("", row) for row in log.splitlines()]
    end = next((i for i, row in enumerate(rows) if row.startswith("##[error]Process completed with exit code")), None)
    if end is None:
        return ""
    start = end
    while start > 0 and not rows[start - 1].startswith("##[endgroup]"):
        start -= 1
    return "\n".join(rows[start:end + 1][-TAIL_LINES:])[-TAIL_CHARS:].replace("```", "'''")


def report(workflow: str, run_url: str, jobs: list[dict], tails: dict[int, str]) -> str:
    parts = [f"A scheduled or tick run of `{workflow}` failed: {run_url}", ""]
    if not jobs:
        parts += ["No job of the run reads failed.", ""]
    for job in jobs:
        parts.append(f"Job `{job['name']}`, failing step: `{job['step']}`")
        if tails.get(job["id"]):
            parts += ["", "```", tails[job["id"]], "```"]
        parts.append("")
    return "\n".join(parts).rstrip() + "\n"


def open_issue(repo: str, wanted: Callable[[str], bool]) -> int | None:
    page = 1
    while True:
        issues = api("GET", f"/repos/{repo}/issues?state=open&per_page=100&page={page}")
        for issue in issues:
            if "pull_request" not in issue and wanted(issue["title"]):
                return issue["number"]
        if len(issues) < 100:
            return None
        page += 1


def is_unattended(event: str, workflow: str, title: str) -> bool:
    """A schedule run, or a dispatch the Worker's cron made, whose title the workflows set to `<workflow> tick`."""
    return event == "schedule" or (event == "workflow_dispatch" and title == f"{workflow} tick")


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    for name in ("repo", "run-id", "workflow", "run-url", "event", "conclusion"):
        ap.add_argument(f"--{name}", required=True)
    ap.add_argument("--title", default="")
    a = ap.parse_args(argv)
    if a.conclusion != "failure" or not is_unattended(a.event, a.workflow, a.title):
        print(f"{a.workflow}: run {a.run_id} is {a.conclusion} from {a.event}, nothing to report")
        return 0
    try:
        jobs = failed_jobs(a.repo, a.run_id)
        tails = {}
        for job in jobs:
            try:
                tails[job["id"]] = tail_of(job_log(a.repo, job["id"]))
            except urllib.error.URLError as error:
                print(f"no log for job {job['name']}: {error}", file=sys.stderr)
        body = report(a.workflow, a.run_url, jobs, tails)
        title = f"{a.workflow}: scheduled run failed"
        number = open_issue(a.repo, title.__eq__)
        if number is None:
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
