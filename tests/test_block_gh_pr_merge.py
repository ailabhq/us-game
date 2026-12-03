"""scripts/block_gh_pr_merge.py: which shell commands the agent hooks deny, and the files that wire it into the harnesses."""

import importlib.util
import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "block_gh_pr_merge.py"

spec = importlib.util.spec_from_file_location("block_gh_pr_merge", SCRIPT)
block = importlib.util.module_from_spec(spec)
spec.loader.exec_module(block)

DENY = [
    "gh pr merge 7 --merge",
    "gh -R ailabhq/us-game pr merge 7",
    "gh pr --repo x/y merge 7",
    "cd x && gh pr merge 7 --merge --match-head-commit abc",
    "gh pr checks 7 --watch && gh pr merge 7",
    "echo hi; gh pr merge 7",
    "gh pr view 7\ngh pr merge 7",
    "FOO=1 gh pr merge 7",
    "env GH_TOKEN=x gh pr merge 7",
    "sudo gh pr merge 7",
    "/opt/homebrew/bin/gh pr merge 7",
    "bash -c 'gh pr merge 7'",
    'sh -c "cd x; gh pr merge 7"',
    "eval gh pr merge 7",
    "echo $(gh pr merge 7)",
    "`gh pr merge 7`",
    "(gh pr merge 7)",
    "true || gh pr merge 7",
    "echo 7 | xargs gh pr merge",
    "if true; then gh pr merge 7; fi",
    "gh api -X PUT repos/ailabhq/us-game/pulls/7/merge",
    "gh api repos/a/b/pulls/7/merge -X PUT",
    "gh pr merge '7",
]
ALLOW = [
    "python3 scripts/land.py 7",
    "python3 scripts/land.py 7 --dry-run",
    "gh pr view 7",
    "gh pr checks 7",
    "gh pr ready 7",
    "gh pr create --title 'x'",
    "gh api repos/a/b/pulls/7",
    "gh issue list",
    "gh run list",
    "git commit -m 'never run gh pr merge'",
    'echo "gh pr merge 7"',
    "grep -rn 'gh pr merge' docs",
    "git log --oneline",
    "",
]


def hook(payload):
    out = subprocess.run([sys.executable, str(SCRIPT)], input=payload, capture_output=True, text=True)
    return out.returncode, out.stdout


class BlockGhPrMerge(unittest.TestCase):
    def test_a_merge_is_denied_with_a_pointer_to_land(self):
        for command in DENY:
            code, stdout = hook(json.dumps({"tool_name": "Bash", "tool_input": {"command": command}}))
            self.assertEqual(code, 0, command)
            decision = json.loads(stdout)["hookSpecificOutput"]
            self.assertEqual(decision["hookEventName"], "PreToolUse", command)
            self.assertEqual(decision["permissionDecision"], "deny", command)
            self.assertIn("scripts/land.py", decision["permissionDecisionReason"], command)

    def test_everything_else_is_silent(self):
        for command in ALLOW:
            self.assertEqual(hook(json.dumps({"tool_input": {"command": command}})), (0, ""), command)

    def test_a_payload_without_a_command_is_silent(self):
        for payload in ('{"tool_input": {"file_path": "a"}}', "{}", "[]", "not json", ""):
            self.assertEqual(hook(payload), (0, ""), payload)

    def test_claude_code_runs_it_before_every_bash_call(self):
        settings = json.loads((ROOT / ".claude" / "settings.json").read_text())
        (entry,) = settings["hooks"]["PreToolUse"]
        self.assertEqual(entry["matcher"], "Bash")
        (command,) = entry["hooks"]
        self.assertEqual(command["type"], "command")
        self.assertIn("scripts/block_gh_pr_merge.py", command["command"])

    def test_the_hook_files_are_not_ignored(self):
        for path in (".claude/settings.json", ".omp/hooks/pre/land-gate.ts"):
            ignored = subprocess.run(["git", "check-ignore", "-q", path], cwd=ROOT).returncode
            self.assertEqual(ignored, 1, f"{path} is ignored by git")


if __name__ == "__main__":
    unittest.main()
