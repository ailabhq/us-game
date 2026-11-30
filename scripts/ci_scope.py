#!/usr/bin/env python3
"""Says whether ci.yml has anything to check for a change: `run` or `skip`.

    git diff --name-only -z <base> HEAD | python3 scripts/ci_scope.py

Reads NUL-separated paths on stdin. A change skips only when every path is under docs/ or is a Markdown file outside
web/. A Markdown file under web/ is data the site serves and the tests read, so it runs. Nothing on stdin runs, because
an empty list means the diff could not be read as often as it means nothing changed.
"""

import sys


def moves_a_check(path: str) -> bool:
    if path.startswith("web/"):
        return True
    return not (path.startswith("docs/") or path.endswith(".md"))


def scope(paths: list[str]) -> str:
    if not paths:
        return "run"
    return "run" if any(moves_a_check(p) for p in paths) else "skip"


if __name__ == "__main__":
    print(scope([p for p in sys.stdin.buffer.read().decode().split("\0") if p]))
