"""scripts/game_watchdog.py against a fake GitHub REST API on 127.0.0.1, and the shape of game-watchdog.yml."""

import json
import os
import re
import subprocess
import sys
import threading
import unittest
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "game_watchdog.py"
WORKFLOWS = ROOT / ".github" / "workflows"
TOKEN = "secret-token"
RUNS = "/repos/ailabhq/us-game/actions/workflows/game-prints.yml/runs"
ISSUES = "/repos/ailabhq/us-game/issues"
NOW = datetime.now(timezone.utc)


def stamp(hours_ago):
    return (NOW - timedelta(hours=hours_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


def run(run_id, hours_ago, conclusion, status="completed"):
    return {"id": run_id, "html_url": f"https://github.com/ailabhq/us-game/actions/runs/{run_id}",
            "status": status, "conclusion": conclusion, "created_at": stamp(hours_ago + 0.1),
            "updated_at": stamp(hours_ago)}


def issue(number, title, **extra):
    return {"number": number, "title": title, **extra}


class FakeGitHub(BaseHTTPRequestHandler):
    state: dict
    requests: list

    def log_message(self, *args):
        pass

    def reply(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_any(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length)) if length else None
        self.requests.append({"method": self.command, "path": self.path, "auth": self.headers.get("Authorization"),
                              "body": body})
        url = urlsplit(self.path)
        query = parse_qs(url.query)
        if self.command == "GET" and url.path == RUNS:
            runs = self.state["runs"]
            if query.get("status") == ["success"]:
                runs = [r for r in runs if r["conclusion"] == "success"][:1]
            return self.reply(200, {"workflow_runs": runs})
        if self.command == "GET" and url.path == ISSUES:
            return self.reply(200, self.state["issues"])
        if self.command == "POST" and url.path == ISSUES:
            return self.reply(201, {"html_url": "https://github.com/ailabhq/us-game/issues/7"})
        if self.command == "POST" and re.fullmatch(ISSUES + r"/\d+/comments", url.path):
            return self.reply(201, {})
        if self.command == "PATCH" and re.fullmatch(ISSUES + r"/\d+", url.path):
            return self.reply(200, {})
        self.reply(500, {"message": f"fake api: unexpected {self.command} {self.path}"})

    do_GET = do_POST = do_PATCH = handle_any


class Watchdog(unittest.TestCase):
    def setUp(self):
        self.state = {"runs": [], "issues": []}
        self.requests = []
        handler = type("Handler", (FakeGitHub,), {"state": self.state, "requests": self.requests})
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def run_script(self, *args):
        env = {**os.environ, "GH_TOKEN": TOKEN, "GITHUB_API_URL": f"http://127.0.0.1:{self.server.server_port}"}
        out = subprocess.run([sys.executable, str(SCRIPT), "--repo", "ailabhq/us-game", *args],
                             env=env, capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        return out.stdout

    def writes(self):
        return [r for r in self.requests if r["method"] != "GET"]

    def stale(self, open_issue=None):
        self.state["runs"] = [run(30, 0.5, "cancelled", "completed"), run(29, 1.5, "cancelled"),
                              run(28, 2.5, "cancelled"), run(27, 3.5, None, "queued"),
                              run(20, 5.2, "success")]
        self.state["issues"] = [open_issue] if open_issue else []

    def fresh(self, open_issue=None):
        self.state["runs"] = [run(30, 0.5, "cancelled"), run(21, 1.2, "success")]
        self.state["issues"] = [open_issue] if open_issue else []

    def test_stale_with_no_issue_opens_one_titled_by_age(self):
        self.stale()
        out = self.run_script()
        (create,) = self.writes()
        self.assertEqual((create["method"], create["path"]), ("POST", ISSUES))
        self.assertEqual(create["body"]["title"], "game-prints: no successful run for 5h")
        self.assertEqual(create["body"]["labels"], ["needs-triage"])
        self.assertEqual(create["auth"], f"Bearer {TOKEN}")
        body = create["body"]["body"]
        self.assertIn("for 5h 1", body)
        self.assertIn("The threshold is 3h.", body)
        self.assertIn("https://github.com/ailabhq/us-game/actions/runs/20", body)
        self.assertIn("Runs since: cancelled 3, queued 1.", body)
        self.assertIn("A cancelled run means it waited for the runner", body)
        self.assertIn("issues/7", out)

    def test_the_counts_leave_out_the_success_and_older_runs_are_not_asked_for(self):
        self.stale()
        self.run_script()
        listing = [r for r in self.requests if r["method"] == "GET" and r["path"].startswith(RUNS)]
        self.assertEqual(len(listing), 2)
        self.assertIn("status=success", listing[0]["path"])
        self.assertIn(f"created=%3E%3D{self.state['runs'][-1]['created_at'].replace(':', '%3A')}", listing[1]["path"])
        self.assertNotIn("success", self.writes()[0]["body"]["body"].split("Runs since:")[1].split("\n")[0])

    def test_stale_with_an_open_issue_comments_and_opens_nothing(self):
        self.stale(issue(12, "game-prints: no successful run for 4h"))
        out = self.run_script()
        (comment,) = self.writes()
        self.assertEqual((comment["method"], comment["path"]), ("POST", f"{ISSUES}/12/comments"))
        self.assertIn("No successful run of `game-prints` for 5h", comment["body"]["body"])
        self.assertIn("commented on #12", out)

    def test_stale_ignores_pull_requests_and_other_titles(self):
        self.stale()
        self.state["issues"] = [issue(5, "game-prints: scheduled run failed"),
                                issue(6, "game-prints: no successful run for 4h", pull_request={})]
        self.run_script()
        (create,) = self.writes()
        self.assertEqual(create["path"], ISSUES)

    def test_fresh_with_an_open_issue_comments_recovery_and_closes_it(self):
        self.fresh(issue(12, "game-prints: no successful run for 4h"))
        out = self.run_script()
        comment, close = self.writes()
        self.assertEqual((comment["method"], comment["path"]), ("POST", f"{ISSUES}/12/comments"))
        self.assertIn("recovered", comment["body"]["body"])
        self.assertIn("https://github.com/ailabhq/us-game/actions/runs/21", comment["body"]["body"])
        self.assertEqual((close["method"], close["path"]), ("PATCH", f"{ISSUES}/12"))
        self.assertEqual(close["body"], {"state": "closed", "state_reason": "completed"})
        self.assertIn("closed #12", out)

    def test_fresh_with_no_issue_writes_nothing(self):
        self.fresh()
        out = self.run_script()
        self.assertEqual(self.writes(), [])
        self.assertIn("nothing to report", out)

    def test_fresh_leaves_an_unrelated_open_issue_alone(self):
        self.fresh(issue(5, "game-prints: scheduled run failed"))
        self.run_script()
        self.assertEqual(self.writes(), [])

    def test_the_threshold_is_an_argument(self):
        self.fresh()
        self.run_script("--threshold-hours", "1")
        (create,) = self.writes()
        self.assertEqual(create["body"]["title"], "game-prints: no successful run for 1h")
        self.assertIn("The threshold is 1h.", create["body"]["body"])

    def test_a_success_just_inside_the_threshold_is_fresh(self):
        self.state["runs"] = [run(21, 2.9, "success")]
        self.run_script()
        self.assertEqual(self.writes(), [])

    def test_a_success_just_past_the_threshold_is_stale(self):
        self.state["runs"] = [run(21, 3.1, "success")]
        self.run_script()
        self.assertEqual(len(self.writes()), 1)

    def test_no_success_at_all_opens_an_issue_that_says_so(self):
        self.state["runs"] = [run(30, 0.5, "cancelled"), run(29, 1.5, "cancelled")]
        self.run_script()
        (create,) = self.writes()
        self.assertEqual(create["body"]["title"], "game-prints: no successful run on record")
        self.assertIn("no successful run on record", create["body"]["body"])
        self.assertIn("Runs since: cancelled 2.", create["body"]["body"])

    def test_an_api_error_fails_the_run(self):
        env = {**os.environ, "GH_TOKEN": TOKEN, "GITHUB_API_URL": f"http://127.0.0.1:{self.server.server_port}/nowhere"}
        out = subprocess.run([sys.executable, str(SCRIPT), "--repo", "ailabhq/us-game"], env=env, capture_output=True, text=True)
        self.assertEqual(out.returncode, 1)
        self.assertIn("500", out.stderr)


class WatchdogWorkflow(unittest.TestCase):
    text = (WORKFLOWS / "game-watchdog.yml").read_text()

    def test_it_runs_on_a_github_hosted_runner_and_not_the_one_it_watches(self):
        self.assertRegex(self.text, r"(?m)^    runs-on: ubuntu-latest$")
        self.assertNotIn("self-hosted", self.text)

    def test_only_a_dispatch_starts_it(self):
        triggers = re.search(r"(?ms)^on:\n(.*?)^permissions:", self.text).group(1)
        self.assertEqual(re.findall(r"(?m)^  (\w+):", triggers), ["workflow_dispatch"])

    def test_it_holds_read_only_contents_and_issues_write_and_no_more(self):
        self.assertRegex(self.text, r"(?m)^permissions:\n  contents: read\n  actions: read\n  issues: write\n")
        self.assertNotIn("write-all", self.text)
        self.assertEqual(len(re.findall(r"(?m)^ +permissions:", self.text)), 0)

    def test_it_has_its_own_concurrency_group(self):
        group = re.search(r"(?m)^  group: (.*)$", self.text).group(1)
        self.assertEqual(group, "game-watchdog")
        self.assertNotEqual(group, "game-writer")

    def test_it_checks_out_the_default_branch_only_and_keeps_no_credentials(self):
        self.assertIn("github.ref == 'refs/heads/main'", self.text)
        self.assertIn("github.repository == 'ailabhq/us-game'", self.text)
        self.assertIn("persist-credentials: false", self.text)
        self.assertNotIn("pull_request", self.text)

    def test_it_takes_the_tick_input_and_run_name_of_the_game_workflows(self):
        self.assertRegex(self.text, r"(?m)^      tick:\n        description: .*\n        type: boolean\n        default: false\n")
        self.assertIn("run-name: \"${{ inputs.tick && format('{0} tick', github.workflow) || '' }}\"\n", self.text)

    def test_the_threshold_input_reaches_the_script_through_the_environment(self):
        self.assertIn('--threshold-hours "$THRESHOLD_HOURS"', self.text)
        self.assertIn("THRESHOLD_HOURS: ${{ inputs.threshold_hours || '3' }}", self.text)
        self.assertNotRegex(self.text, r"run:.*\$\{\{ *inputs")

    def test_the_failure_reporter_does_not_watch_it(self):
        names = re.search(r"workflows: \[(.*?)\]", (WORKFLOWS / "game-failure-issue.yml").read_text()).group(1)
        self.assertNotIn("game-watchdog", names)

    def test_the_title_the_docs_name_is_the_one_the_script_opens(self):
        prefix = re.search(r'TITLE_PREFIX = f"\{WORKFLOW\}: (.*)"', SCRIPT.read_text()).group(1)
        self.assertIn(f"`game-prints: {prefix} for <N>h`", (ROOT / "docs" / "agents" / "drive.md").read_text())


if __name__ == "__main__":
    unittest.main()
