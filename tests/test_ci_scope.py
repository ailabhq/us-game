"""scripts/ci_scope.py and the shape of .github/workflows/ci.yml that makes its `ci` check safe to require."""

import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import ci_scope  # noqa: E402

CI = (ROOT / ".github" / "workflows" / "ci.yml").read_text()


def scope_of(*paths):
    out = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "ci_scope.py")],
        input="\0".join(paths).encode(), capture_output=True, check=True,
    )
    return out.stdout.decode().strip()


class Scope(unittest.TestCase):
    def test_markdown_outside_web_and_docs_skip(self):
        self.assertEqual(scope_of(".forge/garden.md"), "skip")
        self.assertEqual(scope_of("README.md", "docs/agents/drive.md", "docs/images/a.png"), "skip")

    def test_code_runs_and_one_code_file_among_docs_runs(self):
        self.assertEqual(scope_of("game/settle.py"), "run")
        self.assertEqual(scope_of("docs/operating.md", ".github/workflows/ci.yml"), "run")
        self.assertEqual(scope_of("scripts/guards.py", "AGENTS.md"), "run")

    def test_anything_under_web_runs_markdown_included(self):
        self.assertEqual(scope_of("web/data/game/notes.md"), "run")
        self.assertEqual(scope_of("web/js/app/loader.js"), "run")

    def test_an_unreadable_or_empty_diff_runs(self):
        self.assertEqual(scope_of(), "run")
        self.assertEqual(ci_scope.scope([]), "run")

    def test_a_path_with_spaces_is_one_path(self):
        self.assertEqual(scope_of("docs/a b.md"), "skip")
        self.assertEqual(scope_of("docs/a b.md", "x y.py"), "run")

    def test_reads_what_git_diff_prints_on_a_real_range(self):
        with tempfile.TemporaryDirectory() as tmp:
            def git(*args):
                return subprocess.run(["git", "-C", tmp, "-c", "user.name=t", "-c", "user.email=t@t", *args],
                                      capture_output=True, check=True).stdout
            git("init", "-q")
            Path(tmp, "a.py").write_text("x = 1\n")
            git("add", ".")
            git("commit", "-qm", "code")
            Path(tmp, "notes.md").write_text("n\n")
            git("add", ".")
            git("commit", "-qm", "md")
            Path(tmp, "a.py").write_text("x = 2\n")
            git("commit", "-qam", "code again")
            md_only = git("diff", "--name-only", "-z", "HEAD~2", "HEAD~1").decode().split("\0")
            both = git("diff", "--name-only", "-z", "HEAD~2", "HEAD").decode().split("\0")
            self.assertEqual(ci_scope.scope([p for p in md_only if p]), "skip")
            self.assertEqual(ci_scope.scope([p for p in both if p]), "run")


class CiWorkflowShape(unittest.TestCase):
    def test_no_path_filter_so_every_pull_request_and_push_reports(self):
        self.assertNotRegex(CI, r"(?m)^\s+paths(-ignore)?:")
        self.assertRegex(CI, r"(?m)^  pull_request:")
        self.assertRegex(CI, r"(?m)^  push:")

    def test_the_job_is_still_named_ci(self):
        self.assertRegex(CI, r"(?m)^jobs:\n  ci:\n")

    def test_every_step_after_scope_waits_for_its_answer(self):
        steps = re.split(r"(?m)^      - ", CI)[1:]
        names = [re.match(r"(?:name: )?(.*)", s).group(1) for s in steps]
        self.assertIn("Scope", names)
        after = steps[names.index("Scope") + 1:]
        self.assertTrue(after)
        for step in after:
            self.assertIn("steps.scope.outputs.scope == 'run'", step, step.splitlines()[0])

    def test_the_checkout_reaches_the_base_of_a_pull_request(self):
        self.assertRegex(CI, r"actions/checkout@v4\n\s+with:\n\s+fetch-depth: 2")


if __name__ == "__main__":
    unittest.main()
