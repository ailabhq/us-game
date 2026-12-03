#!/usr/bin/env python3
"""Merges a pull request only after its `ci` check passed at the head SHA that gets merged.

    python3 scripts/land.py <pr> [--human] [--dry-run] [--repo ailabhq/us-game] [--timeout 1800] [--interval 15]

`gh pr checks --watch` can return while `ci` is still pending, and branch protection cannot require `ci` because the
game workflows push data commits to main with GITHUB_TOKEN, which get no `ci` run. So this script is the gate. It reads
the PR's head SHA, polls the check runs of exactly that SHA until `ci` completes, refuses unless the conclusion is
`success`, refuses when the PR changes a one-way path of DOORS.md unless --human is given, re-reads the head, and then
merges with a merge commit that GitHub only makes when the head still is that SHA (the merge call's `sha`, the REST form
of `gh pr merge --match-head-commit`). --dry-run does every check and stops before the merge call.

Exit codes, each with one line on stderr naming the next step:
    0  merged, or --dry-run found nothing in the way
    1  `ci` completed without success
    2  the PR changes a one-way path; a human lands it, or pass --human
    3  the head moved while waiting or merging; run again for the new head
    4  no completed `ci` run for the head within --timeout
    5  the PR cannot merge: closed, merged, draft or in conflict
    6  the GitHub API or DOORS.md could not be read

The token is GH_TOKEN or GITHUB_TOKEN, else `gh auth token`. GITHUB_API_URL is the API root, https://api.github.com when
unset. The one-way paths are read from DOORS.md on the PR's base branch, never copied here.
"""

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

REPO = "ailabhq/us-game"
CHECK = "ci"
CHECK_APP = "github-actions"
DOORS_HEADING = "## One-way paths"


class Stop(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code


def token() -> str:
    found = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if found:
        return found
    try:
        return subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        raise Stop(6, "no token: set GH_TOKEN or run `gh auth login`")


def call(method: str, path: str, body: dict | None = None, accept: str = "application/vnd.github+json"):
    root = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
    request = urllib.request.Request(
        root + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            "Authorization": f"Bearer {token()}",
            "Accept": accept,
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "us-game-land",
        },
    )
    return urllib.request.urlopen(request, timeout=30)


def api(method: str, path: str, body: dict | None = None):
    try:
        with call(method, path, body) as response:
            return json.loads(response.read() or "null")
    except urllib.error.HTTPError as error:
        if method == "PUT" and error.code in (405, 409):
            raise
        raise Stop(6, f"GitHub answered {error.code} for {method} {path}") from error
    except urllib.error.URLError as error:
        raise Stop(6, f"GitHub is unreachable for {method} {path}: {error.reason}") from error


def one_way_patterns(doors: str) -> list[str]:
    patterns = []
    inside = False
    for line in doors.splitlines():
        if line.startswith("## "):
            inside = line.strip() == DOORS_HEADING
        elif inside and line.startswith("- "):
            patterns.append(line[2:].strip())
    return patterns


def pattern_regex(pattern: str) -> re.Pattern:
    parts = re.split(r"(\*\*|\*)", pattern.lstrip("/"))
    return re.compile("".join({"**": ".*", "*": "[^/]*"}.get(part) or re.escape(part) for part in parts))


def one_way_files(files: list[dict], patterns: list[str]) -> list[str]:
    regexes = [(pattern, pattern_regex(pattern)) for pattern in patterns]
    hits = []
    for entry in files:
        for path in (entry["filename"], entry.get("previous_filename")):
            if path and any(regex.fullmatch(path) for _, regex in regexes):
                hits.append(path)
    return sorted(set(hits))


def read_doors(repo: str, ref: str) -> list[str]:
    path = f"/repos/{repo}/contents/DOORS.md?ref={urllib.parse.quote(ref)}"
    try:
        with call("GET", path, accept="application/vnd.github.raw+json") as response:
            patterns = one_way_patterns(response.read().decode("utf-8"))
    except (urllib.error.URLError, OSError) as error:
        raise Stop(6, f"DOORS.md on {ref} could not be read: {error}") from error
    if not patterns:
        raise Stop(6, f"DOORS.md on {ref} lists no paths under '{DOORS_HEADING}'")
    return patterns


def changed_files(repo: str, pr: int) -> list[dict]:
    files, page = [], 1
    while True:
        batch = api("GET", f"/repos/{repo}/pulls/{pr}/files?per_page=100&page={page}")
        files += batch
        if len(batch) < 100:
            return files
        page += 1


def ci_run(repo: str, sha: str) -> dict | None:
    runs = api("GET", f"/repos/{repo}/commits/{sha}/check-runs?filter=latest&per_page=100")["check_runs"]
    mine = [run for run in runs if run["name"] == CHECK and (run.get("app") or {}).get("slug") == CHECK_APP]
    return max(mine, key=lambda run: run["id"]) if mine else None


def wait_for_ci(repo: str, pr: int, sha: str, timeout: float, interval: float) -> dict:
    deadline = time.monotonic() + timeout
    last = None
    while True:
        head = api("GET", f"/repos/{repo}/pulls/{pr}")["head"]["sha"]
        if head != sha:
            raise Stop(3, f"the head moved from {sha[:12]} to {head[:12]} while waiting; run land.py again")
        run = ci_run(repo, sha)
        state = "no ci run yet" if run is None else f"ci is {run['status']}"
        if run is not None and run["status"] == "completed":
            return run
        if state != last:
            print(f"waiting: {state} for {sha[:12]}", file=sys.stderr)
            last = state
        if time.monotonic() + interval > deadline:
            raise Stop(4, f"no completed ci run for {sha[:12]} after {timeout:g}s ({state}); is the runner online?")
        time.sleep(interval)


def land(args) -> str:
    repo, pr = args.repo, args.pr
    info = api("GET", f"/repos/{repo}/pulls/{pr}")
    sha = info["head"]["sha"]
    problem = None
    if info["state"] != "open":
        problem = f"PR #{pr} is {'merged' if info.get('merged') else info['state']}; there is nothing to land"
    elif info.get("draft"):
        problem = f"PR #{pr} is a draft and runs no ci; run `gh pr ready {pr}`"
    if problem and not args.dry_run:
        raise Stop(5, problem)
    if problem:
        print(f"dry-run note: {problem}; a real run stops here", file=sys.stderr)

    hits = one_way_files(changed_files(repo, pr), read_doors(repo, info["base"]["ref"]))
    if hits and not args.human:
        raise Stop(2, f"PR #{pr} changes one-way paths ({', '.join(hits)}); a human lands it, or pass --human")

    run = wait_for_ci(repo, pr, sha, args.timeout, args.interval)
    if run["conclusion"] != "success":
        raise Stop(1, f"ci {run['conclusion']} for {sha[:12]} ({run.get('html_url', 'no url')}); fix it and push")
    print(f"ci run {run['id']} succeeded for {sha[:12]}", file=sys.stderr)

    again = api("GET", f"/repos/{repo}/pulls/{pr}")
    if again["head"]["sha"] != sha:
        raise Stop(3, f"the head moved from {sha[:12]} to {again['head']['sha'][:12]}; run land.py again")
    if args.dry_run:
        return f"dry-run: ci passed at {sha}, but {problem}" if problem else f"dry-run: would merge PR #{pr} at {sha}"
    try:
        merged = api("PUT", f"/repos/{repo}/pulls/{pr}/merge", {"merge_method": "merge", "sha": sha})
    except urllib.error.HTTPError as error:
        if error.code == 409:
            raise Stop(3, f"GitHub refused: the head is no longer {sha[:12]}; run land.py again") from error
        raise Stop(5, f"GitHub refused to merge PR #{pr} ({error.code}): in conflict or not mergeable") from error
    return f"merged PR #{pr} at {sha} as {merged.get('sha', '?')}"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Merge a PR once its ci check passed at the head SHA.")
    parser.add_argument("pr", type=int)
    parser.add_argument("--repo", default=REPO)
    parser.add_argument("--human", action="store_true", help="a human approved landing a PR that changes a one-way path")
    parser.add_argument("--dry-run", action="store_true", help="do every check and stop before the merge")
    parser.add_argument("--timeout", type=float, default=1800)
    parser.add_argument("--interval", type=float, default=15)
    args = parser.parse_args(argv)
    try:
        print(land(args))
    except Stop as stop:
        print(f"land: {stop} (exit {stop.code})", file=sys.stderr)
        return stop.code
    return 0


if __name__ == "__main__":
    sys.exit(main())
