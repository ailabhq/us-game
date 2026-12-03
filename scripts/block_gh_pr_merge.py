#!/usr/bin/env python3
"""Agent hook: denies a shell command that merges a PR without going through scripts/land.py.

    echo '{"tool_input": {"command": "gh pr merge 7 --merge"}}' | python3 scripts/block_gh_pr_merge.py

Reads a PreToolUse payload on stdin (Claude Code's shape; .omp/hooks/pre/land-gate.ts passes the same shape). A
command that runs `gh pr merge`, or `gh api` on a `pulls/<n>/merge` path, prints a deny decision and exits 0. Any other
command prints nothing. A command that only mentions `gh pr merge` in a quoted argument, such as a commit message, is
not a merge. This stops an agent's honest mistake; it is not a security boundary, because `scripts/land.py` is the gate
that checks `ci`.
"""

import json
import re
import shlex
import sys

REASON = ("Do not run `gh pr merge` directly: it can merge while `ci` is still pending. "
          "Run `python3 scripts/land.py <pr>` instead; it waits for `ci` at the head SHA and merges only on success. "
          "See docs/agents/drive.md, 'Land a PR'.")
OPERATORS = {";", "&", "&&", "|", "||", "(", ")", "\n", "|&"}
WRAPPERS = {"env", "command", "exec", "sudo", "time", "nohup", "nice", "xargs", "builtin", "then", "do", "else", "!"}
MERGE_PATH = re.compile(r"pulls/\d+/merge\b")
LOOSE = re.compile(r"\bgh\b.*\bpr\b.*\bmerge\b|\bgh\b.*\bapi\b.*pulls/\d+/merge\b", re.S)


def segments(command: str) -> list[list[str]]:
    lexer = shlex.shlex(command, posix=True, punctuation_chars=";&|()\n")
    lexer.whitespace = " \t\r"
    lexer.whitespace_split = True
    parts, current = [], []
    for token in lexer:
        if token and set(token) <= set(";&|()\n"):
            parts.append(current)
            current = []
        else:
            current.append(token.lstrip("`$"))
    parts.append(current)
    return [part for part in parts if part]


def is_gh_merge(tokens: list[str]) -> bool:
    start = next((i for i, token in enumerate(tokens) if token.rsplit("/", 1)[-1] == "gh"), None)
    if start is None:
        return False
    before = tokens[:start]
    if any(token not in WRAPPERS and not re.fullmatch(r"\w+=.*|-.*|\d+[smhd]?", token) for token in before):
        return False
    words, skip = [], False
    for token in tokens[start + 1:]:
        if skip:
            skip = False
        elif token in ("-R", "--repo", "--hostname"):
            skip = True
        elif not token.startswith("-"):
            words.append(token)
    return words[:2] == ["pr", "merge"] or (words[:1] == ["api"] and any(MERGE_PATH.search(w) for w in words[1:]))


def inner_commands(tokens: list[str]) -> list[str]:
    found = []
    for i, token in enumerate(tokens):
        name = token.rsplit("/", 1)[-1]
        if name == "eval":
            found.append(" ".join(tokens[i + 1:]))
        elif name in ("bash", "sh", "zsh") and "-c" in tokens[i + 1:]:
            after = tokens[i + 1:]
            found += after[after.index("-c") + 1:][:1]
    return found


def merges(command: str, depth: int = 0) -> bool:
    try:
        parts = segments(command)
    except ValueError:
        return bool(LOOSE.search(command))
    return any(is_gh_merge(tokens) or (depth < 3 and any(merges(inner, depth + 1) for inner in inner_commands(tokens)))
               for tokens in parts)


def main() -> int:
    try:
        command = json.load(sys.stdin).get("tool_input", {}).get("command")
    except (json.JSONDecodeError, AttributeError):
        return 0
    if isinstance(command, str) and merges(command):
        json.dump({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                          "permissionDecisionReason": REASON}}, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
