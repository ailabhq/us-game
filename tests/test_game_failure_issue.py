"""scripts/game_failure_issue.py against a fake `gh` on PATH, and the shape of game-failure-issue.yml."""

import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "game_failure_issue.py"
WORKFLOWS = ROOT / ".github" / "workflows"

FAKE_GH = """#!/usr/bin/env python3
import json, os, sys
d = os.environ["FAKE_GH_DIR"]
args = sys.argv[1:]
with open(os.path.join(d, "calls.jsonl"), "a") as f:
    f.write(json.dumps(args) + "\\n")
def canned(name):
    with open(os.path.join(d, name)) as f:
        return f.read()
if args[:2] == ["run", "view"] and "--json" in args:
    sys.stdout.write(canned("jobs.json"))
elif args[:2] == ["run", "view"] and "--log-failed" in args:
    sys.stdout.write(canned("log.txt"))
elif args[:2] == ["issue", "list"]:
    sys.stdout.write(canned("issues.json"))
elif args[:2] == ["issue", "create"]:
    print("https://github.com/ailabhq/us-game/issues/7")
elif args[:2] == ["issue", "comment"]:
    pass
else:
    sys.exit("fake gh: unexpected " + " ".join(args))
"""

SETTLE_JOBS = {"jobs": [{"name": "prints", "conclusion": "failure", "steps": [
    {"name": "Set up job", "conclusion": "success"},
    {"name": "Record the Prints that are due", "conclusion": "success"},
    {"name": "Settle the Turns", "conclusion": "failure"},
    {"name": "Build the League", "conclusion": "skipped"},
    {"name": "Commit and deploy", "conclusion": "failure"},
]}]}


def log_row(step, n, text):
    return f"prints\t{step}\t2026-11-30T12:07:{n:02d}.1234567Z {text}"


LOG = "\n".join(
    [log_row("Settle the Turns", 0, f"line {i}") for i in range(40)]
    + [log_row("Settle the Turns", 41, "settle: refused Turn 12, dump does not match its .ots"),
       log_row("Settle the Turns", 42, "##[error]Process completed with exit code 1."),
       log_row("Commit and deploy", 43, "the rebase onto main failed")]
) + "\n"


class Reporter(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        gh = self.dir / "gh"
        gh.write_text(FAKE_GH)
        gh.chmod(gh.stat().st_mode | stat.S_IEXEC)
        (self.dir / "jobs.json").write_text(json.dumps(SETTLE_JOBS))
        (self.dir / "log.txt").write_text(LOG)
        (self.dir / "issues.json").write_text("[]")

    def run_script(self, workflow="game-prints", event="schedule", conclusion="failure"):
        env = {**os.environ, "PATH": f"{self.dir}{os.pathsep}{os.environ['PATH']}", "FAKE_GH_DIR": str(self.dir)}
        out = subprocess.run(
            [sys.executable, str(SCRIPT), "--repo", "ailabhq/us-game", "--run-id", "99", "--workflow", workflow,
             "--run-url", "https://github.com/ailabhq/us-game/actions/runs/99", "--event", event,
             "--conclusion", conclusion],
            env=env, capture_output=True, text=True,
        )
        self.assertEqual(out.returncode, 0, out.stderr)
        calls_file = self.dir / "calls.jsonl"
        calls = [json.loads(line) for line in calls_file.read_text().splitlines()] if calls_file.exists() else []
        return out.stdout, calls

    def writes(self, calls):
        return [c for c in calls if c[:2] in (["issue", "create"], ["issue", "comment"])]

    def flag(self, call, name):
        return call[call.index(name) + 1]

    def test_first_failure_opens_an_issue_titled_by_workflow(self):
        out, calls = self.run_script()
        (create,) = self.writes(calls)
        self.assertEqual(create[:2], ["issue", "create"])
        self.assertEqual(self.flag(create, "--title"), "game-prints: scheduled run failed")
        self.assertEqual(self.flag(create, "--label"), "needs-triage")
        self.assertEqual(self.flag(create, "--repo"), "ailabhq/us-game")
        body = self.flag(create, "--body")
        self.assertIn("https://github.com/ailabhq/us-game/actions/runs/99", body)
        self.assertIn("failing step: `Settle the Turns`", body)
        self.assertIn("settle: refused Turn 12, dump does not match its .ots", body)
        self.assertIn("issues/7", out)

    def test_tail_is_the_failing_step_only_without_timestamps_and_capped(self):
        _, calls = self.run_script()
        body = self.flag(self.writes(calls)[0], "--body")
        self.assertNotIn("the rebase onto main failed", body)
        self.assertNotRegex(body, r"\d{4}-\d\d-\d\dT")
        self.assertNotIn("line 0\n", body)
        self.assertIn("line 39", body)
        self.assertLessEqual(len(re.findall(r"^line \d+$", body, re.M)), 25)

    def test_a_repeat_comments_on_the_open_issue_and_opens_nothing(self):
        (self.dir / "issues.json").write_text(json.dumps([
            {"number": 3, "title": "game-turn: scheduled run failed"},
            {"number": 5, "title": "game-prints: scheduled run failed"},
        ]))
        out, calls = self.run_script()
        (comment,) = self.writes(calls)
        self.assertEqual(comment[:3], ["issue", "comment", "5"])
        self.assertIn("failing step: `Settle the Turns`", self.flag(comment, "--body"))
        self.assertIn("commented on #5", out)

    def test_an_open_issue_of_another_workflow_does_not_take_the_comment(self):
        (self.dir / "issues.json").write_text(json.dumps([{"number": 3, "title": "game-turn: scheduled run failed"}]))
        _, calls = self.run_script()
        self.assertEqual(self.writes(calls)[0][:2], ["issue", "create"])

    def test_a_success_or_a_manual_run_does_nothing(self):
        for conclusion, event in (("success", "schedule"), ("cancelled", "schedule"), ("failure", "workflow_dispatch")):
            with self.subTest(conclusion=conclusion, event=event):
                out, calls = self.run_script(conclusion=conclusion, event=event)
                self.assertEqual(calls, [])
                self.assertIn("nothing to report", out)

    def test_a_failed_job_with_no_failed_step_is_still_reported(self):
        timed_out = {"jobs": [{"name": "turn", "conclusion": "failure", "steps": [
            {"name": "Open the next Turn", "conclusion": "cancelled"}]}]}
        (self.dir / "jobs.json").write_text(json.dumps(timed_out))
        (self.dir / "log.txt").write_text("")
        _, calls = self.run_script(workflow="game-turn")
        body = self.flag(self.writes(calls)[0], "--body")
        self.assertIn("Job `turn`, failing step: `none: the job failed outside a step, such as a timeout`", body)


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

    def test_the_job_runs_only_for_a_failed_scheduled_run_in_this_repo(self):
        job_if = re.search(r"(?m)^    if: (.*)$", self.text).group(1)
        for part in ("github.repository == 'ailabhq/us-game'",
                     "github.event.workflow_run.conclusion == 'failure'",
                     "github.event.workflow_run.event == 'schedule'"):
            self.assertIn(part, job_if)

    def test_the_label_is_one_of_the_triage_vocabulary(self):
        label = re.search(r'LABEL = "(.*)"', SCRIPT.read_text()).group(1)
        vocabulary = (ROOT / "docs" / "agents" / "triage-labels.md").read_text()
        self.assertIn(f"| `{label}` ", vocabulary)


if __name__ == "__main__":
    unittest.main()
