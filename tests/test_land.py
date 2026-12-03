"""scripts/land.py against a fake GitHub REST API on 127.0.0.1."""

import importlib.util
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
SCRIPT = ROOT / "scripts" / "land.py"
TOKEN = "secret-token"
OLD, NEW = "a" * 40, "b" * 40
REPO = "/repos/ailabhq/us-game"

spec = importlib.util.spec_from_file_location("land", SCRIPT)
land = importlib.util.module_from_spec(spec)
spec.loader.exec_module(land)


def ci(status, conclusion=None, run_id=1, app="github-actions", name="ci"):
    return {"id": run_id, "name": name, "status": status, "conclusion": conclusion, "app": {"slug": app},
            "html_url": f"https://github.com/ailabhq/us-game/runs/{run_id}"}


class FakeGitHub(BaseHTTPRequestHandler):
    state: dict
    requests: list

    def log_message(self, *args):
        pass

    def reply(self, code, body=b""):
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def json(self, code, value):
        self.reply(code, json.dumps(value).encode())

    def handle_any(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length)) if length else None
        self.requests.append({"method": self.command, "path": self.path, "auth": self.headers.get("Authorization"),
                              "body": body})
        state, path = self.state, self.path.split("?")[0]
        if self.command == "GET" and path == f"{REPO}/pulls/7":
            state["pulls"] += 1
            if state["pulls"] in state["push_at_pull"]:
                state["head"] = NEW
            return self.json(200, {"state": state["state"], "draft": state["draft"], "merged": state["state"] == "closed",
                                   "head": {"sha": state["head"]}, "base": {"ref": "main"}})
        if self.command == "GET" and path == f"{REPO}/pulls/7/files":
            return self.json(200, [{"filename": name} for name in state["files"]])
        if self.command == "GET" and path == f"{REPO}/contents/DOORS.md":
            return self.reply(200, (ROOT / "DOORS.md").read_bytes())
        if self.command == "GET" and path == f"{REPO}/commits/{state['head']}/check-runs":
            runs = state["checks"][min(state["polls"], len(state["checks"]) - 1)]
            state["polls"] += 1
            return self.json(200, {"check_runs": runs})
        if self.command == "GET" and re.fullmatch(rf"{REPO}/commits/\w+/check-runs", path):
            return self.json(200, {"check_runs": []})
        if self.command == "PUT" and path == f"{REPO}/pulls/7/merge":
            if state["merge_code"] != 200:
                return self.json(state["merge_code"], {"message": "refused"})
            return self.json(200, {"merged": True, "sha": "c" * 40})
        self.reply(500, f"fake api: unexpected {self.command} {self.path}".encode())

    do_GET = do_PUT = handle_any


class Land(unittest.TestCase):
    def setUp(self):
        self.state = {"head": OLD, "state": "open", "draft": False, "files": ["web/js/main.js"],
                      "checks": [[ci("completed", "success")]], "polls": 0, "pulls": 0, "push_at_pull": (),
                      "merge_code": 200}
        self.requests = []
        handler = type("Handler", (FakeGitHub,), {"state": self.state, "requests": self.requests})
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def run_land(self, *args):
        env = {**os.environ, "GH_TOKEN": TOKEN, "GITHUB_API_URL": f"http://127.0.0.1:{self.server.server_port}"}
        return subprocess.run([sys.executable, str(SCRIPT), "7", "--interval", "0.05", "--timeout", "5", *args],
                              env=env, capture_output=True, text=True)

    def merges(self):
        return [r for r in self.requests if r["method"] == "PUT"]

    def test_pending_then_success_merges_the_head_sha(self):
        self.state["checks"] = [[], [ci("queued")], [ci("in_progress")], [ci("completed", "success")]]
        out = self.run_land()
        self.assertEqual(out.returncode, 0, out.stderr)
        (merge,) = self.merges()
        self.assertEqual(merge["body"], {"merge_method": "merge", "sha": OLD})
        self.assertEqual(merge["auth"], f"Bearer {TOKEN}")
        self.assertEqual(self.state["polls"], 4)
        self.assertIn(f"merged PR #7 at {OLD}", out.stdout)

    def test_a_ci_that_is_still_pending_never_merges(self):
        self.state["checks"] = [[ci("in_progress")]]
        out = self.run_land("--timeout", "0.3")
        self.assertEqual(out.returncode, 4, out.stderr)
        self.assertEqual(self.merges(), [])
        self.assertIn("no completed ci run", out.stderr)

    def test_a_failed_ci_refuses(self):
        self.state["checks"] = [[ci("completed", "failure")]]
        out = self.run_land()
        self.assertEqual(out.returncode, 1, out.stderr)
        self.assertEqual(self.merges(), [])
        self.assertIn("ci failure", out.stderr)

    def test_a_skipped_or_cancelled_ci_refuses(self):
        for conclusion in ("skipped", "cancelled"):
            self.state["checks"] = [[ci("completed", conclusion)]]
            self.assertEqual(self.run_land().returncode, 1, conclusion)
        self.assertEqual(self.merges(), [])

    def test_another_check_or_app_does_not_stand_in_for_ci(self):
        self.state["checks"] = [[ci("completed", "success", name="lint"),
                                 ci("completed", "success", run_id=2, app="evil-app")]]
        out = self.run_land("--timeout", "0.3")
        self.assertEqual(out.returncode, 4, out.stderr)
        self.assertEqual(self.merges(), [])

    def test_the_latest_ci_run_decides(self):
        self.state["checks"] = [[ci("completed", "failure", run_id=1), ci("in_progress", run_id=2)],
                                [ci("completed", "failure", run_id=1), ci("completed", "success", run_id=2)]]
        out = self.run_land()
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(self.state["polls"], 2)

    def test_a_push_while_waiting_refuses_and_merges_nothing(self):
        self.state["checks"] = [[ci("in_progress")], [ci("in_progress")], [ci("completed", "success")]]
        self.state["push_at_pull"] = (3,)
        out = self.run_land()
        self.assertEqual(out.returncode, 3, out.stderr)
        self.assertEqual(self.merges(), [])
        self.assertIn(NEW[:12], out.stderr)

    def test_a_push_after_ci_passed_refuses_at_the_last_read(self):
        self.state["push_at_pull"] = (3,)
        out = self.run_land()
        self.assertEqual(out.returncode, 3, out.stderr)
        self.assertEqual(self.merges(), [])

    def test_github_refusing_a_moved_head_exits_3(self):
        self.state["merge_code"] = 409
        out = self.run_land()
        self.assertEqual(out.returncode, 3, out.stderr)
        self.assertEqual(len(self.merges()), 1)

    def test_a_conflict_exits_5(self):
        self.state["merge_code"] = 405
        self.assertEqual(self.run_land().returncode, 5)

    def test_a_one_way_path_refuses_without_human_and_before_waiting(self):
        for path in (".github/workflows/ci.yml", "worker/wrangler.toml", "DOORS.md",
                     "web/data/game/turns/3/dump-1.json", "worker/migrations/0004_x.sql"):
            self.state["files"] = ["web/js/main.js", path]
            out = self.run_land()
            self.assertEqual(out.returncode, 2, f"{path}: {out.stderr}")
            self.assertIn(path, out.stderr)
        self.assertEqual(self.merges(), [])
        self.assertEqual(self.state["polls"], 0)

    def test_human_lets_a_one_way_path_through_once_ci_is_green(self):
        self.state["files"] = [".github/workflows/ci.yml"]
        out = self.run_land("--human")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(self.merges()[0]["body"]["sha"], OLD)

    def test_human_does_not_skip_ci(self):
        self.state["files"] = [".github/workflows/ci.yml"]
        self.state["checks"] = [[ci("completed", "failure")]]
        self.assertEqual(self.run_land("--human").returncode, 1)
        self.assertEqual(self.merges(), [])

    def test_a_renamed_away_one_way_path_counts(self):
        files = [{"filename": "docs/old.json", "previous_filename": "web/data/game/voids.json"}]
        self.assertEqual(land.one_way_files(files, land.one_way_patterns((ROOT / "DOORS.md").read_text())),
                         ["web/data/game/voids.json"])

    def test_a_draft_refuses_and_a_closed_pr_refuses(self):
        self.state["draft"] = True
        out = self.run_land()
        self.assertEqual(out.returncode, 5, out.stderr)
        self.assertIn("gh pr ready 7", out.stderr)
        self.state.update(draft=False, state="closed")
        self.assertEqual(self.run_land().returncode, 5)
        self.assertEqual(self.merges(), [])

    def test_dry_run_checks_everything_and_never_merges(self):
        out = self.run_land("--dry-run")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(self.merges(), [])
        self.assertIn(f"dry-run: would merge PR #7 at {OLD}", out.stdout)

    def test_dry_run_reads_a_merged_pr_and_still_finds_its_ci(self):
        self.state["state"] = "closed"
        out = self.run_land("--dry-run")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("a real run stops here", out.stderr)
        self.assertIn(f"ci run 1 succeeded for {OLD[:12]}", out.stderr)
        self.assertEqual(self.merges(), [])

    def test_dry_run_still_refuses_a_failed_ci(self):
        self.state["checks"] = [[ci("completed", "failure")]]
        self.assertEqual(self.run_land("--dry-run").returncode, 1)


class OneWayPaths(unittest.TestCase):
    def patterns(self):
        return land.one_way_patterns((ROOT / "DOORS.md").read_text())

    def test_the_list_comes_from_doors_md_and_is_not_copied_into_the_script(self):
        patterns = self.patterns()
        self.assertIn("worker/wrangler.toml", patterns)
        self.assertGreaterEqual(len(patterns), 10)
        source = SCRIPT.read_text()
        for pattern in patterns:
            if pattern != "/DOORS.md":
                self.assertNotIn(pattern, source)

    def test_only_the_paths_section_is_read(self):
        doors = "## One-way paths\n- /A.md\n- dir/**\n\n## One-way actions\n- Deploying the Worker\n"
        self.assertEqual(land.one_way_patterns(doors), ["/A.md", "dir/**"])

    def test_matching(self):
        patterns = self.patterns()
        hit = lambda path: bool(land.one_way_files([{"filename": path}], patterns))
        for path in ("DOORS.md", "LAWS.md", ".github/workflows/game-turn.yml", "worker/migrations/0001.sql",
                     "worker/migrations/sub/x.sql", "worker/src/auth.js", "web/data/game/turns/12/dump-3.json",
                     "web/data/game/sanctions.json", "web/data/game/scenarios/a/b.json"):
            self.assertTrue(hit(path), path)
        for path in ("docs/DOORS.md", "worker/src/auth.js.bak", "worker/src/index.js", "web/data/game/turns/12/packet.json",
                     "web/data/game/turns/12/x/dump-3.json", "web/data/game/sanctions.json/x", ".github/CODEOWNERS"):
            self.assertFalse(hit(path), path)


if __name__ == "__main__":
    unittest.main()
