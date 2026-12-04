"""scripts/game_failure_issue.py against a fake GitHub REST API on 127.0.0.1, and the shape of game-failure-issue.yml."""

import json
import os
import re
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "game_failure_issue.py"
WORKFLOWS = ROOT / ".github" / "workflows"
TOKEN = "secret-token"

SETTLE_JOBS = {"jobs": [{"id": 555, "name": "prints", "conclusion": "failure", "steps": [
    {"name": "Set up job", "conclusion": "success"},
    {"name": "Record the Prints that are due", "conclusion": "success"},
    {"name": "Settle the Turns", "conclusion": "failure"},
    {"name": "Build the League", "conclusion": "skipped"},
    {"name": "Commit and deploy", "conclusion": "failure"},
]}]}


def row(n, text):
    return f"{chr(0xfeff) if n == 0 else ''}2026-11-30T12:07:{n % 60:02d}.1234567Z {text}"


def raw_log(output_lines):
    rows = [
        "##[group]Run actions/checkout@v4", "Syncing repository", "##[endgroup]",
        "##[group]Run python3 -m game prints poll", "python3 -m game prints poll", "##[endgroup]",
        "prints poll: recorded 2 Prints",
        "##[group]Run python3 -m game settle", "python3 -m game settle", "##[endgroup]",
        *output_lines,
        "##[error]Process completed with exit code 1.",
        "##[group]Run ./.github/actions/commit-data", "##[endgroup]",
        "##[error]the rebase onto main failed",
    ]
    return "\n".join(row(i, text) for i, text in enumerate(rows)) + "\n"


LONG_LOG = raw_log([f"line {i}" for i in range(40)] + ["settle: refused Turn 12, dump does not match its .ots"])


class FakeGitHub(BaseHTTPRequestHandler):
    state: dict
    requests: list

    def log_message(self, *args):
        pass

    def reply(self, code, body=b"", headers=()):
        self.send_response(code)
        for name, value in headers:
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_any(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length)) if length else None
        self.requests.append({"method": self.command, "path": self.path, "auth": self.headers.get("Authorization"),
                              "body": body})
        path = self.path.split("?")[0]
        if self.command == "GET" and path == "/repos/ailabhq/us-game/actions/runs/99/jobs":
            return self.reply(200, json.dumps(self.state["jobs"]).encode())
        if self.command == "GET" and path.startswith("/repos/ailabhq/us-game/actions/jobs/") and path.endswith("/logs"):
            if self.state["log"] is None:
                return self.reply(404, b'{"message": "Not Found"}')
            return self.reply(302, headers=[("Location", f"http://127.0.0.1:{self.server.server_port}/blob/log")])
        if self.command == "GET" and path == "/blob/log":
            return self.reply(200, self.state["log"].encode())
        if self.command == "GET" and path == "/repos/ailabhq/us-game/issues":
            return self.reply(200, json.dumps(self.state["issues"]).encode())
        if self.command == "POST" and path == "/repos/ailabhq/us-game/issues":
            return self.reply(201, json.dumps({"html_url": "https://github.com/ailabhq/us-game/issues/7"}).encode())
        if self.command == "POST" and re.fullmatch(r"/repos/ailabhq/us-game/issues/\d+/comments", path):
            return self.reply(201, b"{}")
        self.reply(500, f"fake api: unexpected {self.command} {self.path}".encode())

    do_GET = do_POST = handle_any


class Reporter(unittest.TestCase):
    def setUp(self):
        self.state = {"jobs": SETTLE_JOBS, "log": LONG_LOG, "issues": []}
        self.requests = []
        handler = type("Handler", (FakeGitHub,), {"state": self.state, "requests": self.requests})
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def run_script(self, workflow="game-prints", event="schedule", conclusion="failure", title=None):
        env = {**os.environ, "GH_TOKEN": TOKEN, "GITHUB_API_URL": f"http://127.0.0.1:{self.server.server_port}"}
        out = subprocess.run(
            [sys.executable, str(SCRIPT), "--repo", "ailabhq/us-game", "--run-id", "99", "--workflow", workflow,
             "--run-url", "https://github.com/ailabhq/us-game/actions/runs/99", "--event", event,
             "--conclusion", conclusion, *(["--title", title] if title is not None else [])],
            env=env, capture_output=True, text=True,
        )
        self.assertEqual(out.returncode, 0, out.stderr)
        return out.stdout, self.requests

    def writes(self, requests):
        return [r for r in requests if r["method"] == "POST"]

    def test_first_failure_opens_an_issue_titled_by_workflow(self):
        out, requests = self.run_script()
        (create,) = self.writes(requests)
        self.assertEqual(create["path"], "/repos/ailabhq/us-game/issues")
        self.assertEqual(create["body"]["title"], "game-prints: scheduled run failed")
        self.assertEqual(create["body"]["labels"], ["needs-triage"])
        body = create["body"]["body"]
        self.assertIn("https://github.com/ailabhq/us-game/actions/runs/99", body)
        self.assertIn("failing step: `Settle the Turns`", body)
        self.assertIn("settle: refused Turn 12, dump does not match its .ots", body)
        self.assertIn("issues/7", out)

    def test_tail_is_the_failing_step_only_without_timestamps_and_capped(self):
        _, requests = self.run_script()
        body = self.writes(requests)[0]["body"]["body"]
        self.assertNotIn("the rebase onto main failed", body)
        self.assertNotRegex(body, r"\d{4}-\d\d-\d\dT")
        self.assertNotIn("line 0\n", body)
        self.assertIn("line 39", body)
        self.assertIn("##[error]Process completed with exit code 1.", body)
        self.assertLessEqual(len(re.findall(r"^line \d+$", body, re.M)), 25)

    def test_a_short_step_does_not_pull_in_the_step_before_it(self):
        self.state["log"] = raw_log(["settle: refused Turn 12"])
        _, requests = self.run_script()
        body = self.writes(requests)[0]["body"]["body"]
        self.assertIn("settle: refused Turn 12", body)
        self.assertNotIn("prints poll: recorded 2 Prints", body)
        self.assertNotIn("python3 -m game settle", body)

    def test_the_token_goes_to_the_api_and_never_to_the_blob_host(self):
        _, requests = self.run_script()
        blob = [r for r in requests if r["path"] == "/blob/log"]
        self.assertEqual(len(blob), 1)
        self.assertIsNone(blob[0]["auth"])
        api = [r for r in requests if r["path"] != "/blob/log"]
        self.assertTrue(api)
        self.assertEqual({r["auth"] for r in api}, {f"Bearer {TOKEN}"})

    def test_a_repeat_comments_on_the_open_issue_and_opens_nothing(self):
        self.state["issues"] = [
            {"number": 3, "title": "game-turn: scheduled run failed"},
            {"number": 4, "title": "game-prints: scheduled run failed", "pull_request": {}},
            {"number": 5, "title": "game-prints: scheduled run failed"},
        ]
        out, requests = self.run_script()
        (comment,) = self.writes(requests)
        self.assertEqual(comment["path"], "/repos/ailabhq/us-game/issues/5/comments")
        self.assertIn("failing step: `Settle the Turns`", comment["body"]["body"])
        self.assertIn("commented on #5", out)

    def test_an_open_issue_of_another_workflow_does_not_take_the_comment(self):
        self.state["issues"] = [{"number": 3, "title": "game-turn: scheduled run failed"}]
        _, requests = self.run_script()
        self.assertEqual(self.writes(requests)[0]["path"], "/repos/ailabhq/us-game/issues")

    def test_a_success_or_a_manual_run_does_nothing(self):
        for conclusion, event in (("success", "schedule"), ("cancelled", "schedule"), ("failure", "workflow_dispatch")):
            with self.subTest(conclusion=conclusion, event=event):
                out, requests = self.run_script(conclusion=conclusion, event=event)
                self.assertEqual(requests, [])
                self.assertIn("nothing to report", out)

    def test_a_failed_tick_opens_an_issue(self):
        out, requests = self.run_script(workflow="game-turn", event="workflow_dispatch", title="game-turn tick")
        (create,) = self.writes(requests)
        self.assertEqual(create["body"]["title"], "game-turn: scheduled run failed")
        self.assertIn("issues/7", out)

    def test_a_failed_manual_dispatch_does_nothing(self):
        for title in ("", "game-turn", "Merge pull request #5 from x/y", "game-prints tick", "game-turn ticks"):
            with self.subTest(title=title):
                out, requests = self.run_script(workflow="game-turn", event="workflow_dispatch", title=title)
                self.assertEqual(requests, [])
                self.assertIn("nothing to report", out)

    def test_a_tick_that_succeeded_does_nothing(self):
        _, requests = self.run_script(event="workflow_dispatch", conclusion="success", title="game-prints tick")
        self.assertEqual(requests, [])

    def test_a_failed_job_with_no_failed_step_is_still_reported(self):
        self.state["jobs"] = {"jobs": [{"id": 556, "name": "turn", "conclusion": "failure", "steps": [
            {"name": "Open the next Turn", "conclusion": "cancelled"}]}]}
        self.state["log"] = "##[error]The job running on runner has exceeded the maximum execution time of 15 minutes.\n"
        _, requests = self.run_script(workflow="game-turn")
        body = self.writes(requests)[0]["body"]["body"]
        self.assertIn("Job `turn`, failing step: `none: the job failed outside a step, such as a timeout`", body)

    def test_a_log_that_cannot_be_read_still_reports_the_step(self):
        self.state["log"] = None
        _, requests = self.run_script()
        body = self.writes(requests)[0]["body"]["body"]
        self.assertIn("failing step: `Settle the Turns`", body)
        self.assertNotIn("```", body)


class ReporterWorkflow(unittest.TestCase):
    text = (WORKFLOWS / "game-failure-issue.yml").read_text()

    def test_it_watches_exactly_the_three_game_workflows_by_name(self):
        names = re.search(r"workflows: \[(.*?)\]", self.text).group(1).split(", ")
        self.assertEqual(names, ["game-prints", "game-lock", "game-turn"])
        for name in names:
            self.assertRegex((WORKFLOWS / f"{name}.yml").read_text(), rf"(?m)^name: {name}$")

    def test_only_this_workflow_holds_issues_write_and_the_game_jobs_do_not(self):
        self.assertRegex(self.text, r"(?m)^permissions:\n  contents: read\n  actions: read\n  issues: write\n")
        for name in ("game-prints", "game-lock", "game-turn"):
            self.assertNotIn("issues:", (WORKFLOWS / f"{name}.yml").read_text())

    def test_the_job_runs_only_for_a_failed_scheduled_or_tick_run_in_this_repo(self):
        job_if = re.search(r"(?m)^    if: (.*)$", self.text).group(1)
        for part in ("github.repository == 'ailabhq/us-game'",
                     "github.event.workflow_run.conclusion == 'failure'",
                     "github.event.workflow_run.event == 'schedule'",
                     "github.event.workflow_run.event == 'workflow_dispatch'",
                     "github.event.workflow_run.display_title == format('{0} tick', github.event.workflow.name)"):
            self.assertIn(part, job_if)

    def test_the_workflow_name_never_comes_from_the_run_name(self):
        # The tick runs set run-name, so workflow_run.name is `game-prints tick`; every tick failure was skipped.
        self.assertNotIn("workflow_run.name", self.text)
        self.assertIn("WORKFLOW: ${{ github.event.workflow.name }}", self.text)

    def test_the_job_passes_the_run_title_to_the_script(self):
        self.assertIn('--title "$TITLE"', self.text)
        self.assertIn("TITLE: ${{ github.event.workflow_run.display_title }}", self.text)

    def test_the_label_is_one_of_the_triage_vocabulary(self):
        label = re.search(r'LABEL = "(.*)"', SCRIPT.read_text()).group(1)
        vocabulary = (ROOT / "docs" / "agents" / "triage-labels.md").read_text()
        self.assertIn(f"| `{label}` ", vocabulary)


class TickWorkflows(unittest.TestCase):
    def test_each_game_workflow_takes_a_boolean_tick_and_titles_the_run_after_it(self):
        for name in ("game-prints", "game-lock", "game-turn"):
            text = (WORKFLOWS / f"{name}.yml").read_text()
            with self.subTest(workflow=name):
                self.assertRegex(text, r"(?m)^      tick:\n        description: .*\n        type: boolean\n        default: false\n")
                self.assertIn(
                    "run-name: \"${{ inputs.tick && format('{0} tick', github.workflow) || '' }}\"\n", text)


if __name__ == "__main__":
    unittest.main()
