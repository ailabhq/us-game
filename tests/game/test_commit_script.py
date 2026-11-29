"""`.github/actions/commit-data/commit.sh` against scratch bare repos and a stand-in for GitHub's API.

The script pushes to main with `git push`, so each case has a bare `origin.git`, a shallow clone of it as the runner's
checkout, and a local HTTP server that answers the two calls the script makes: the deploy.yml dispatch and the list of
deploy.yml runs. A `curl` shim on PATH records the argv curl was started with.
"""

import http.server
import json
import os
import shutil
import stat
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = Path(os.environ.get("COMMIT_SH") or ROOT / ".github" / "actions" / "commit-data" / "commit.sh")
TOKEN = "ghs_SECRET0123456789"
DATA = "web/data/game"
REPO = "ailabhq/us-game"
DISPATCH = f"/repos/{REPO}/actions/workflows/deploy.yml/dispatches"
RUNS = f"/repos/{REPO}/actions/workflows/deploy.yml/runs?branch=main&per_page=1"


class Handler(http.server.BaseHTTPRequestHandler):
    def reply(self, status: int, body: bytes = b"") -> None:
        self.send_response(status)
        if 300 <= status < 400:
            self.send_header("Location", f"http://127.0.0.1:{self.server.server_port}/moved")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def record(self) -> str:
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
        self.server.requests.append({"method": self.command, "path": self.path, "body": body,
                                     "authorization": self.headers.get("Authorization")})
        return body

    def do_POST(self):
        self.record()
        status = self.server.dispatch_status
        self.reply(status, b'{"message":"no"}' if status >= 400 else b"")

    def do_GET(self):
        self.record()
        self.reply(self.server.runs_status, self.server.runs_body)

    def log_message(self, *args):
        pass


def git(cwd: Path, *args: str) -> str:
    env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@e.invalid",
           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@e.invalid"}
    return subprocess.run(["git", *args], cwd=cwd, env=env, check=True, capture_output=True, text=True).stdout.strip()


def write(root: Path, files: dict[str, str]) -> None:
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")


class CommitScriptCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        self.server.requests, self.server.dispatch_status = [], 204
        self.server.runs_status, self.server.runs_body = 200, b'{"total_count":0,"workflow_runs":[]}'
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.origin, self.seed, self.work = self.tmp / "origin.git", self.tmp / "seed", self.tmp / "work"
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(self.origin)], check=True)
        subprocess.run(["git", "init", "-q", "-b", "main", str(self.seed)], check=True)
        # A curl shim that records its argv, then runs the real curl with the same stdin.
        shim = self.tmp / "bin"
        shim.mkdir()
        self.argv_log = self.tmp / "curl-argv"
        shim_path = shim / "curl"
        shim_path.write_text(f'#!/bin/sh\nprintf "%s\\n" "$@" >>"{self.argv_log}"\nexec "{shutil.which("curl")}" "$@"\n')
        shim_path.chmod(shim_path.stat().st_mode | stat.S_IEXEC)
        self.shim = shim

    def commit_to_origin(self, files: dict[str, str], message: str = "c") -> str:
        write(self.seed, files)
        git(self.seed, "add", "-A")
        git(self.seed, "commit", "-q", "-m", message)
        git(self.seed, "push", "-q", str(self.origin), "main")
        return git(self.seed, "rev-parse", "HEAD")

    def checkout(self) -> Path:
        """The runner's checkout: actions/checkout's shallow clone of main."""
        subprocess.run(["git", "clone", "-q", "--depth", "1", f"file://{self.origin}", str(self.work)], check=True)
        return self.work

    def runs_say(self, head_sha: str | None) -> None:
        runs = [] if head_sha is None else [{"head_sha": head_sha, "head_branch": "main", "status": "completed"}]
        self.server.runs_body = json.dumps({"total_count": len(runs), "workflow_runs": runs}).encode()

    def run_script(self, mode: str = "data", **env: str) -> subprocess.CompletedProcess:
        out = self.tmp / "github-output"
        out.write_text("")
        full = {**os.environ, "PATH": f"{self.shim}{os.pathsep}{os.environ['PATH']}", "MODE": mode, "MESSAGE": "game: m",
                "GITHUB_OUTPUT": str(out), "GITHUB_TOKEN": TOKEN, "GITHUB_REPOSITORY": REPO, "GITHUB_RUN_ID": "7",
                "GITHUB_API_URL": f"http://127.0.0.1:{self.server.server_port}", "GITHUB_SERVER_URL": "https://github.com",
                **env}
        done = subprocess.run(["bash", str(SCRIPT)], cwd=self.work, env=full, capture_output=True, text=True)
        done.output = out.read_text()
        done.log = done.stdout + done.stderr
        return done

    def posts(self) -> list[dict]:
        return [r for r in self.server.requests if r["method"] == "POST"]

    def gets(self) -> list[dict]:
        return [r for r in self.server.requests if r["method"] == "GET"]

    def origin_head(self) -> str:
        return git(self.origin, "rev-parse", "main")


SEED = {f"{DATA}/series/A.json": '{"a":1}\n', "docs/r.md": "x\n", "worker/index.js": "w\n", "web/index.html": "h\n"}


class DispatchTest(CommitScriptCase):
    """The dispatch after a push: only HTTP 204 is a deploy."""

    def setUp(self):
        super().setUp()
        self.commit_to_origin(SEED, "seed")
        self.checkout()
        write(self.work, {f"{DATA}/series/B.json": '{"b":2}\n'})

    def test_204_pushes_and_dispatches_once(self):
        done = self.run_script()
        self.assertEqual(done.returncode, 0, done.log)
        self.assertIn("deploy.yml dispatched.", done.log)
        self.assertEqual([r["path"] for r in self.posts()], [DISPATCH])
        self.assertEqual(json.loads(self.posts()[0]["body"]), {"ref": "main"})
        self.assertEqual(git(self.origin, "log", "-1", "--format=%s", "main"), "game: m")
        self.assertIn("committed=true", done.output)

    def test_any_other_status_fails_with_the_gh_hint_and_never_says_dispatched(self):
        for status in (200, 201, 202, 301, 302, 307, 404, 422, 500):
            with self.subTest(status=status):
                self.server.dispatch_status = status
                self.server.requests.clear()
                shutil.rmtree(self.work)
                self.checkout()
                write(self.work, {f"{DATA}/series/B{status}.json": "{}\n"})
                done = self.run_script()
                self.assertEqual(done.returncode, 1, done.log)
                self.assertNotIn("deploy.yml dispatched.", done.log)
                self.assertIn("is on main but the deploy was not started", done.log)
                self.assertIn(f"HTTP {status}", done.log)
                self.assertIn(f"gh workflow run deploy.yml -R {REPO} --ref main", done.log)
                self.assertEqual(len(self.posts()), 1)

    def test_an_unreachable_api_fails_with_the_same_hint(self):
        done = self.run_script(GITHUB_API_URL="http://127.0.0.1:1")
        self.assertEqual(done.returncode, 1, done.log)
        self.assertNotIn("deploy.yml dispatched.", done.log)
        self.assertIn(f"gh workflow run deploy.yml -R {REPO} --ref main", done.log)

    def test_the_token_reaches_the_api_and_never_curls_argv_or_the_log(self):
        done = self.run_script()
        self.assertEqual(done.returncode, 0, done.log)
        self.assertEqual(self.posts()[0]["authorization"], f"Bearer {TOKEN}")
        self.assertTrue(self.argv_log.exists(), "the curl shim never ran")
        self.assertNotIn(TOKEN, self.argv_log.read_text())
        self.assertNotIn("Authorization", self.argv_log.read_text())
        self.assertNotIn(TOKEN, done.log)

    def test_the_token_stays_out_of_argv_on_a_failed_dispatch_too(self):
        self.server.dispatch_status = 403
        done = self.run_script()
        self.assertEqual(done.returncode, 1)
        self.assertNotIn(TOKEN, self.argv_log.read_text())
        self.assertNotIn(TOKEN, done.log)


class StagingTest(CommitScriptCase):
    def setUp(self):
        super().setUp()
        self.commit_to_origin(SEED, "seed")
        self.checkout()

    def test_a_change_outside_the_data_directory_fails_and_pushes_nothing(self):
        write(self.work, {"docs/new.txt": "y\n"})
        before = self.origin_head()
        done = self.run_script()
        self.assertEqual(done.returncode, 1)
        self.assertIn("outside web/data/game", done.log)
        self.assertEqual((self.origin_head(), self.posts()), (before, []))

    def test_main_that_moved_is_rebased_onto_once(self):
        write(self.work, {f"{DATA}/series/B.json": "{}\n"})
        other = self.tmp / "other"
        subprocess.run(["git", "clone", "-q", f"file://{self.origin}", str(other)], check=True)
        write(other, {f"{DATA}/series/C.json": "{}\n"})
        git(other, "add", "-A")
        git(other, "commit", "-q", "-m", "other")
        git(other, "push", "-q", "origin", "main")
        done = self.run_script()
        self.assertEqual(done.returncode, 0, done.log)
        self.assertEqual(git(self.origin, "log", "--format=%s", "main").split("\n"), ["game: m", "other", "seed"])
        self.assertEqual(len(self.posts()), 1)

    def test_a_tmp_file_left_by_a_cut_short_write_is_never_committed(self):
        write(self.work, {f"{DATA}/series/B.json": "{}\n", f"{DATA}/league.json.tmp": "{", f"{DATA}/series/A.json.tmp": "{",
                          f"{DATA}/turns/2026-W50/scores.json.tmp": "{"})
        done = self.run_script()
        self.assertEqual(done.returncode, 0, done.log)
        pushed = git(self.origin, "ls-tree", "-r", "--name-only", "main").split("\n")
        self.assertIn(f"{DATA}/series/B.json", pushed)
        self.assertEqual([name for name in pushed if name.endswith(".tmp")], [])

    def test_a_tmp_file_alone_is_nothing_to_commit(self):
        write(self.work, {f"{DATA}/league.json.tmp": "{"})
        before = self.origin_head()
        self.runs_say(None)
        done = self.run_script()
        self.assertEqual((done.returncode, self.origin_head()), (0, before), done.log)
        self.assertIn("committed=false", done.output)


class MissedDeployTest(CommitScriptCase):
    """A clean tree, with a commit that was pushed and never deployed: the previous job died between push and dispatch."""

    def setUp(self):
        super().setUp()
        self.deployed = self.commit_to_origin(SEED, "seed")
        self.after = None

    def clean_run(self, files: dict[str, str] | None = None, runs: str | None = "deployed") -> subprocess.CompletedProcess:
        if files:
            self.after = self.commit_to_origin(files, "game: data")
        self.checkout()
        self.runs_say(self.deployed if runs == "deployed" else runs)
        return self.run_script()

    def test_a_data_commit_after_the_newest_deploy_run_is_deployed(self):
        done = self.clean_run({f"{DATA}/series/B.json": "{}\n"})
        self.assertEqual(done.returncode, 0, done.log)
        self.assertIn("committed=false", done.output)
        self.assertEqual([r["path"] for r in self.gets()], [RUNS])
        self.assertEqual([r["path"] for r in self.posts()], [DISPATCH])
        self.assertEqual(self.gets()[0]["authorization"], f"Bearer {TOKEN}")
        self.assertIn("deploy.yml dispatched.", done.log)
        self.assertNotIn(TOKEN, self.argv_log.read_text())

    def test_a_worker_commit_after_it_is_deployed_too(self):
        done = self.clean_run({"worker/index.js": "w2\n"})
        self.assertEqual((done.returncode, len(self.posts())), (0, 1), done.log)

    def test_several_commits_since_are_looked_through(self):
        self.commit_to_origin({"docs/a.md": "a\n"}, "docs")
        done = self.clean_run({f"{DATA}/series/B.json": "{}\n"})
        self.assertEqual((done.returncode, len(self.posts())), (0, 1), done.log)

    def test_the_newest_run_at_head_deploys_nothing(self):
        self.checkout()
        self.runs_say(git(self.work, "rev-parse", "HEAD"))
        done = self.run_script()
        self.assertEqual(done.returncode, 0, done.log)
        self.assertEqual((len(self.gets()), self.posts()), (1, []))
        self.assertIn("committed=false", done.output)

    def test_commits_since_that_touch_neither_web_nor_worker_deploy_nothing(self):
        done = self.clean_run({"docs/r.md": "y\n", "game/x.py": "z\n"})
        self.assertEqual(done.returncode, 0, done.log)
        self.assertEqual((len(self.gets()), self.posts()), (1, []))

    def test_no_deploy_run_at_all_is_reported_and_dispatches_nothing(self):
        done = self.clean_run({f"{DATA}/series/B.json": "{}\n"}, runs=None)
        self.assertEqual(done.returncode, 0, done.log)
        self.assertEqual(self.posts(), [])

    def test_a_head_sha_that_history_does_not_hold_is_deployed_to_be_safe(self):
        done = self.clean_run({f"{DATA}/series/B.json": "{}\n"}, runs="0" * 40)
        self.assertEqual((done.returncode, len(self.posts())), (0, 1), done.log)

    def test_a_failed_lookup_warns_and_does_not_fail_the_job(self):
        for status, body in ((500, b"{}"), (403, b'{"message":"no"}'), (200, b"not json"), (200, b"{}")):
            with self.subTest(status=status, body=body):
                self.server.requests.clear()
                shutil.rmtree(self.work, ignore_errors=True)
                self.commit_to_origin({f"{DATA}/series/{status}{len(body)}.json": "{}\n"}, "d")
                self.checkout()
                self.server.runs_status, self.server.runs_body = status, body
                done = self.run_script()
                self.assertEqual(done.returncode, 0, done.log)
                self.assertIn("::warning::", done.log)
                self.assertEqual(self.posts(), [])
                self.assertIn("committed=false", done.output)

    def test_an_unreachable_api_warns_and_does_not_fail_the_job(self):
        self.commit_to_origin({f"{DATA}/series/B.json": "{}\n"}, "d")
        self.checkout()
        done = self.run_script(GITHUB_API_URL="http://127.0.0.1:1")
        self.assertEqual(done.returncode, 0, done.log)
        self.assertIn("::warning::", done.log)

    def test_a_dispatch_that_fails_here_fails_the_job_with_the_hint(self):
        self.server.dispatch_status = 302
        done = self.clean_run({f"{DATA}/series/B.json": "{}\n"})
        self.assertEqual(done.returncode, 1, done.log)
        self.assertIn(f"gh workflow run deploy.yml -R {REPO} --ref main", done.log)

    def test_a_job_that_committed_does_not_look_the_runs_up(self):
        self.checkout()
        write(self.work, {f"{DATA}/series/B.json": "{}\n"})
        done = self.run_script()
        self.assertEqual(done.returncode, 0, done.log)
        self.assertEqual((self.gets(), len(self.posts())), ([], 1))


if __name__ == "__main__":
    unittest.main()
