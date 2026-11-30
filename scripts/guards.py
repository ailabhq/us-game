#!/usr/bin/env python3
"""Checks that stop known bad shapes from growing: copied blocks, helpers written twice, swallowed errors, god files, dead exports, facts kept equal by a comment, broken doc links, unrecorded fork edits, time decisions on two clocks.

    python3 scripts/guards.py            # all rules, what CI runs
    python3 scripts/guards.py --only file-size,copies
    python3 scripts/guards.py --prune    # lower or delete baseline entries the code has outgrown

Each rule counts findings per stable key and compares them with scripts/guards.baseline.json, the debt present when
the guards landed. More findings than the baseline allows fails. Fewer only warns, naming the entry to lower or delete,
so a PR that removes baselined debt never breaks another open PR, whichever lands first. The baseline only shrinks.

copies            jscpd over web/js, worker/src and game, test files and the test kit included; key is a file pair,
                  value its duplicated lines. A block of COPY_MIN_LINES lines and COPY_MIN_TOKENS tokens counts
owned-rules       a rule that has one home (`verdict`, `signedPct`, `swapGlobals`) written out again elsewhere; jscpd
                  cannot see these, they are a line or three. Key is file and rule, value the matches. Add an entry
                  to OWNED when review finds a shared helper written a second time
swallowed-errors  `.catch(() => null)` and friends, and `catch {}` with nothing inside, in web/js and worker/src
file-size         line budget per file; a few named files have their own, every other file has the default
dead-code         knip (web/js, worker/src) and vulture (game); knip runs in production mode, so an export only a
                  test imports counts as dead. A file knip cannot reach from its entries fails too: its exports
                  would go unchecked
cron-weekdays     a cron expression in worker/wrangler.toml or .github/workflows with a number in its day-of-week
                  field; Cloudflare counts 1 as Sunday and GitHub counts 1 as Monday, so a copied cron runs on the
                  wrong day. Spell the day MON..SUN, which both read the same
doc-links         every `<path>.md`, `<path>.md#anchor` and `<path>.md, "Heading"` in code and docs must name a file
                  and a heading that exist. No baseline: a broken link is fixed, never allowed
fork-ledger       a file of the usaciv import that no longer matches it needs a row in FORK.md. The import is
                  recorded in scripts/usaciv-files.json (path to sha256), so CI needs no history. No baseline
keep-in-sync      a comment that says two files must be kept equal ("keep in sync", "mirrors x.py", "same as x.js"), in
                  web/js, worker/src and game; the fact has one owner the other side reads, or a test that fails on
                  drift. No baseline
two-clocks        a function in web/js that compares a clock read (`performance.now()`, `Date.now()` or a name the
                  module assigns one to) and also waits on setTimeout or setInterval. A mocked timer keeps the clock
                  real, so the outcome depends on how fast the machine runs. No baseline

Needs node (npx), and uvx or pip for vulture. Tool versions are pinned below.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent.parent
BASELINE_PATH = Path(__file__).with_name("guards.baseline.json")
BASELINE_REL = BASELINE_PATH.relative_to(ROOT).as_posix()

JSCPD = "jscpd@5.4.3"
KNIP = "knip@6.49.0"
VULTURE = "2.16"

JS_ROOTS = ("web/js", "worker/src")
PY_ROOTS = ("game",)
NON_PRODUCTION = ("*.test.js", "testkit.js", "run-tests.js")
TOOL_TIMEOUT = 120
COPY_MIN_LINES = 4
COPY_MIN_TOKENS = 50
RULES = ("copies", "owned-rules", "swallowed-errors", "file-size", "dead-code", "cron-weekdays", "doc-links", "fork-ledger", "keep-in-sync", "two-clocks")
NO_BASELINE = ("doc-links", "fork-ledger", "keep-in-sync", "two-clocks")
DEFAULT_CEILING = 2400
NAMED_BUDGETS = ("web/js/main.js", "web/js/app/boot.js", "web/js/ext/predict/sheet.js", "game/__main__.py")

FIXES = {
    "copies": "extract the shared block into one helper both places call; a test's repeated setup goes in web/js/ext/predict/testkit.js. A copy is not a baseline entry; the baseline only holds copies that already existed.",
    "owned-rules": "call the owner named on the line instead of writing the rule again. A rule that must differ from the owner's is a change to the owner, not a second copy.",
    "swallowed-errors": "log the error (console.warn with what failed) or let it reach the loader in web/js/app/loader.js. A catch that must stay silent needs a comment saying why.",
    "file-size": f"put the new code in its own module instead of growing this file. Budgets only go down: edit {BASELINE_REL} to lower one, or run `python3 scripts/guards.py --prune`.",
    "cron-weekdays": "spell the day of the week MON..SUN (a range is MON-FRI, a list MON,WED). Cloudflare numbers weekdays 1 = Sunday to 7 = Saturday and GitHub numbers 0 = Sunday to 6 = Saturday, so the same digit means two days.",
    "dead-code": "delete the export (the function too, if nothing calls it, and any test that only pinned it). If a framework calls it by name, make its file an entry in KNIP_WEB or KNIP_WORKER in scripts/guards.py with a comment saying who calls it. Never add it to the baseline.",
    "doc-links": "point the reference at a file and heading that exist: fix the path or the anchor, or move the text it names. A heading is its GitHub slug (lower case, punctuation dropped, spaces as hyphens).",
    "fork-ledger": "add a row to the table in FORK.md: the commit title, the file's path, why the edit was needed, and whether usaciv could take it. One row may list several files.",
    "keep-in-sync": "a fact held in two places by a comment drifts. Give it one owner: put it in data the other side already loads (the packet carries `series.source_name`), or in a module both import (web/js/ext/predict/link.js); where neither is possible, a test that runs both sides and fails on a difference (tests/test_js_parity.py). Then delete the comment.",
    "two-clocks": "decide with the timer the follow-up already runs on: a pending timer means the window is still open (createCameraEvents in web/js/app/hit.js, pendingTap in web/js/app/input.js). A clock the decision truly needs is passed in beside the timers, as createChip in web/js/ext/predict/chip.js takes `now` and `timers`.",
}


class ToolError(Exception):
    pass


@dataclass
class Scan:
    """Findings of one rule: count per key, and where to point the developer for each key."""

    found: dict[str, int] = field(default_factory=dict)
    sites: dict[str, list[tuple[str, str]]] = field(default_factory=dict)

    def add(self, key: str, where: str, detail: str, count: int = 1) -> None:
        self.found[key] = self.found.get(key, 0) + count
        self.sites.setdefault(key, []).append((where, detail))


def run(cmd: list[str], env: dict[str, str] | None = None, cwd: Path = ROOT) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            cmd, cwd=cwd, capture_output=True, text=True, timeout=TOOL_TIMEOUT, env={**os.environ, **(env or {})}
        )
    except FileNotFoundError:
        raise ToolError(f"`{cmd[0]}` is not on PATH") from None
    except subprocess.TimeoutExpired:
        raise ToolError(f"`{' '.join(cmd)}` ran over {TOOL_TIMEOUT}s") from None


def source_files(roots: tuple[str, ...], suffixes: tuple[str, ...]) -> list[str]:
    out = []
    for root in roots:
        for dirpath, dirs, names in os.walk(ROOT / root):
            dirs[:] = sorted(d for d in dirs if d not in ("node_modules", "__pycache__"))
            out += [(Path(dirpath) / n).relative_to(ROOT).as_posix() for n in sorted(names) if n.endswith(suffixes)]
    return out


def is_test_support(path: str) -> bool:
    name = path.rsplit("/", 1)[-1]
    return name.endswith(".test.js") or name in ("testkit.js", "run-tests.js")


def read(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def line_of(text: str, offset: int) -> int:
    return text.count("\n", 0, offset) + 1


# -- copies --------------------------------------------------------------------------------------------------------


def scan_copies(directory: Path = ROOT) -> Scan:
    with tempfile.TemporaryDirectory() as out:
        ignore = ",".join(f"**/{g}" for g in ("node_modules/**", "__pycache__/**"))
        proc = run(
            ["npx", "--yes", JSCPD, *(r for r in (*JS_ROOTS, *PY_ROOTS) if (directory / r).is_dir()), "--format", "javascript,python", "--min-lines", str(COPY_MIN_LINES),
             "--min-tokens", str(COPY_MIN_TOKENS), "--ignore", ignore, "--absolute", "--silent", "--reporters", "json",
             "--output", out],
            cwd=directory,
        )
        report = Path(out) / "jscpd-report.json"
        if not report.exists():
            raise ToolError(f"jscpd wrote no report (exit {proc.returncode}): {proc.stderr.strip()[-400:]}")
        clones = json.loads(report.read_text())["duplicates"]
    scan = Scan()
    for c in clones:
        a, b = c["firstFile"], c["secondFile"]
        pa, pb = (Path(f["name"]).resolve().relative_to(directory.resolve()).as_posix() for f in (a, b))
        first, second = sorted([(pa, a["start"], a["end"]), (pb, b["start"], b["end"])])
        key = f"{first[0]} <> {second[0]}"
        where = f"{first[0]}:{first[1]}-{first[2]}"
        scan.add(key, where, f"copied at {second[0]}:{second[1]}-{second[2]} ({c['lines']} lines)", c["lines"])
    return scan


# -- owned rules ---------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Owned:
    """A rule written once, in `owner`. `pattern` finds it written out again; `tests` picks which files are searched."""

    name: str
    pattern: re.Pattern[str]
    owner: str
    use: str
    tests: bool = False


OWNED = (
    Owned(
        "signed-percent",
        re.compile(r'\?\s*"\+"\s*:\s*"\u2212"'),
        "web/js/format.js",
        "call `signedPct` from web/js/format.js, which writes a signed percent",
    ),
    Owned(
        "range-verdict",
        re.compile(r"\bprint\b\s*[<>]=?\s*[\w.]*\.(?:low|high)\b|\.(?:low|high)\s*[<>]=?\s*[\w.]*\bprint\b"),
        "web/js/ext/predict/results.js",
        "call `verdict` from web/js/ext/predict/results.js, which says whether a range caught the Print, ends included",
    ),
    Owned(
        "test-globals",
        re.compile(
            r"Object\.(?:getOwnPropertyDescriptor|defineProperty)\(\s*globalThis\b|\bdelete\s+globalThis\.\w"
            r"|\bglobalThis\.(?:document|location|history|localStorage|sessionStorage|navigator|window|fetch|__\w+)\s*=(?!=)"
        ),
        "web/js/ext/predict/testkit.js",
        "call `swapGlobals` from web/js/ext/predict/testkit.js, which sets a browser global for a test and puts the real one back",
        tests=True,
    ),
)


def owned_in(text: str, rule: Owned) -> list[int]:
    return [line_of(text, m.start()) for m in rule.pattern.finditer(text)]


def scan_owned(rules: tuple[Owned, ...] = OWNED, files: dict[str, str] | None = None) -> Scan:
    """`files` maps a path to its text; by default every .js file under JS_ROOTS."""
    if files is None:
        files = {path: read(path) for path in source_files(JS_ROOTS, (".js",))}
    scan = Scan()
    for path, text in files.items():
        for rule in rules:
            if path == rule.owner or rule.tests != is_test_support(path):
                continue
            for line in owned_in(text, rule):
                scan.add(f"{path} | {rule.name}", f"{path}:{line}", f"writes the rule again; {rule.use}")
    return scan


# -- swallowed errors ----------------------------------------------------------------------------------------------

SWALLOW = re.compile(
    r"\.catch\(\s*(?:\([^()]*\)|\w+)\s*=>\s*(?:null|undefined|void 0|\[\]|\{\s*\}|\(\{\s*\}\)|\(\[\]\))\s*\)"
    r"|\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}"
)


def swallowed_in(text: str) -> list[tuple[int, str]]:
    return [(line_of(text, m.start()), re.sub(r"\s+", " ", m.group())) for m in SWALLOW.finditer(text)]


def scan_swallowed() -> Scan:
    scan = Scan()
    for path in source_files(JS_ROOTS, (".js",)):
        if is_test_support(path):
            continue
        for line, shape in swallowed_in(read(path)):
            scan.add(f"{path} | {shape}", f"{path}:{line}", shape)
    return scan


# -- file size -----------------------------------------------------------------------------------------------------


def scan_sizes() -> Scan:
    scan = Scan()
    for path in source_files((*JS_ROOTS, *PY_ROOTS), (".js", ".py")):
        scan.add(path, f"{path}:1", "", len(read(path).splitlines()))
    return scan


# -- dead code -----------------------------------------------------------------------------------------------------


def knip_config(entry: list[str], project: list[str]) -> dict:
    return {
        "entry": entry,
        "project": project,
        "ignoreExportsUsedInFile": True,
        "ignoreDependencies": [".*"],
        "ignoreUnresolved": [".*"],
        "vitest": False,
    }


# web/js/ext/index.js loads each extension with import(spec), a computed path knip cannot follow, so every
# extension's index.js is an entry. Anything else loaded that way shows up as an unreachable file and fails.
KNIP_WEB = knip_config(
    ["web/js/main.js", "web/js/ext/*/index.js", "web/dev/gallery.js", "web/dev/trailer/main.js"],
    ["web/js/**/*.js", *(f"!**/{g}" for g in NON_PRODUCTION)],
)
KNIP_WORKER = knip_config(["worker/src/index.js"], ["worker/src/**/*.js"])


UNREACHABLE = "unreachable file"
UNREACHABLE_FIX = (
    "knip finds no import path to this file, so it checks none of its exports. If it is loaded by import(spec), "
    "add its entry to KNIP_WEB in scripts/guards.py. Otherwise delete it."
)


def scan_knip(config: dict, directory: Path = ROOT) -> Scan:
    with tempfile.TemporaryDirectory() as tmp:
        cfg = Path(tmp) / "knip.json"
        cfg.write_text(json.dumps(config))
        proc = run(
            ["npx", "--yes", KNIP, "--directory", str(directory), "--config", str(cfg), "--include",
             "exports,types,nsExports,nsTypes,files", "--reporter", "json", "--no-progress", "--no-config-hints"]
        )
    try:
        issues = json.loads(proc.stdout)["issues"]
    except (ValueError, KeyError):
        raise ToolError(f"knip gave no JSON (exit {proc.returncode}): {(proc.stderr or proc.stdout).strip()[-400:]}") from None
    scan = Scan()
    for issue in issues:
        if issue.get("files"):
            scan.add(f"{issue['file']} | {UNREACHABLE}", f"{issue['file']}:1", UNREACHABLE_FIX)
        for kind in ("exports", "types", "nsExports", "nsTypes"):
            for e in issue.get(kind, []):
                scan.add(f"{issue['file']}#{e['name']}", f"{issue['file']}:{e['line']}", f"unused export `{e['name']}`")
    return scan


VULTURE_LINE = re.compile(r"^(?P<file>[^:]+):(?P<line>\d+): (?P<what>.+) \(\d+% confidence\)$")


def vulture_cmd() -> tuple[list[str], dict[str, str]]:
    if shutil.which("uvx"):
        return ["uvx", f"vulture@{VULTURE}"], {}
    target = Path.home() / ".cache" / "us-game-guards" / f"vulture-{VULTURE}"
    if not target.exists():
        install = run([sys.executable, "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
                       "--target", str(target), f"vulture=={VULTURE}"])
        if install.returncode:
            shutil.rmtree(target, ignore_errors=True)
            raise ToolError(f"could not install vulture=={VULTURE}: {install.stderr.strip()[-400:]}")
    return [sys.executable, "-m", "vulture"], {"PYTHONPATH": str(target)}


def scan_vulture() -> Scan:
    cmd, env = vulture_cmd()
    proc = run([*cmd, *PY_ROOTS, "--min-confidence", "60"], env)
    if proc.returncode not in (0, 3):
        raise ToolError(f"vulture exit {proc.returncode}: {(proc.stderr or proc.stdout).strip()[-400:]}")
    scan = Scan()
    for raw in proc.stdout.splitlines():
        m = VULTURE_LINE.match(raw)
        if m:
            scan.add(f"{m['file']} | {m['what']}", f"{m['file']}:{m['line']}", m["what"])
    return scan


def scan_dead() -> Scan:
    with ThreadPoolExecutor(3) as pool:
        parts = [pool.submit(scan_knip, KNIP_WEB), pool.submit(scan_knip, KNIP_WORKER), pool.submit(scan_vulture)]
        merged = Scan()
        for part in parts:
            scan = part.result()
            merged.found |= scan.found
            merged.sites |= scan.sites
    return merged


# -- cron weekdays -------------------------------------------------------------------------------------------------

CRON_FILES = ("worker/wrangler.toml",)
CRON_DIRS = (".github/workflows",)
TOML_CRONS = re.compile(r"^\s*crons\s*=\s*\[(?P<list>.*?)\]", re.DOTALL | re.MULTILINE)
QUOTED = re.compile(r"\"([^\"\n]*)\"|'([^'\n]*)'")
YAML_CRON = re.compile(r"^\s*-?\s*cron:\s*(?:\"(?P<d>[^\"\n]*)\"|'(?P<s>[^'\n]*)'|(?P<p>[^\s#]+(?:[ \t]+[^\s#]+)*))", re.MULTILINE)


def crons_in(text: str, path: str) -> list[tuple[int, str]]:
    """Every cron expression in a wrangler.toml `crons` list or a workflow `cron:` key, with its line."""
    if path.endswith(".toml"):
        found = []
        for block in TOML_CRONS.finditer(text):
            for q in QUOTED.finditer(block["list"]):
                found.append((line_of(text, block.start("list") + q.start()), q.group(1) or q.group(2) or ""))
        return found
    return [(line_of(text, m.start()), (m["d"] or m["s"] or m["p"]).strip()) for m in YAML_CRON.finditer(text)]


def numeric_weekdays_in(text: str, path: str) -> list[tuple[int, str]]:
    """The crons whose fifth field (day of week) holds a digit, as (line, cron)."""
    return [(line, cron) for line, cron in crons_in(text, path)
            if len(cron.split()) == 5 and re.search(r"\d", cron.split()[4])]


def scan_cron_weekdays() -> Scan:
    scan = Scan()
    paths = [*CRON_FILES, *sorted(p.relative_to(ROOT).as_posix() for d in CRON_DIRS for p in (ROOT / d).glob("*.y*ml"))]
    for path in paths:
        for line, cron in numeric_weekdays_in(read(path), path):
            scan.add(f"{path} | numeric weekday", f"{path}:{line}", f"cron `{cron}` numbers its weekday")
    return scan


# -- doc links -----------------------------------------------------------------------------------------------------

DOC_SUFFIXES = (".md", ".js", ".py", ".html", ".toml", ".yml")
DOC_SKIP_DIRS = ("web/data/", "tests/")
# Files whose `.md` paths are not links: a generated file names inputs this repo may not hold, a skill's template
# shows an example tree, the garden queue records each finding as it was seen, local skill files included, and the
# verification skill's tester scripts build the names of prompts they read and reports they write.
DOC_SKIP_FILES = (
    "review-forge.md",
    "docs/agents/domain.md",
    ".forge/garden.md",
    ".claude/skills/verify-us-game/scripts/testers/run_tester.py",
    ".claude/skills/verify-us-game/scripts/testers/timeline.py",
)
# A path ending in .md, then optionally `#anchor` or a quoted heading, as in `<path>.md, "Section"`. A URL is blanked first.
DOC_REF = re.compile(
    r"(?<![\w/.:@-])((?:[\w.-]+/)*[\w-][\w.-]*\.md)(?!\w)(?:#([\w%-]+)|[`)\]]*,?[ \t]+(?:section[ \t]+)?[\"“]([^\"”\n]+)[\"”])?"
)
HEADING = re.compile(r"^#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*$")


def headings_of(text: str) -> list[str]:
    """Heading texts of a Markdown file, with inline links and code marks reduced to their words."""
    out, fenced = [], False
    for line in text.splitlines():
        if line.lstrip().startswith(("```", "~~~")):
            fenced = not fenced
        elif not fenced and (m := HEADING.match(line)):
            out.append(re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", m[1]).replace("`", ""))
    return out


def slugs_of(headings: list[str]) -> set[str]:
    """GitHub's anchors: lower case, anything but letters, digits, `_`, `-` and spaces dropped, spaces to hyphens, a
    repeated heading numbered from -1."""
    seen: dict[str, int] = {}
    out = set()
    for h in headings:
        slug = re.sub(r"[^\w\- ]", "", h.lower()).replace(" ", "-")
        n = seen.get(slug, 0)
        seen[slug] = n + 1
        out.add(slug if n == 0 else f"{slug}-{n}")
    return out


def doc_link_problems(texts: dict[str, str], paths: set[str]) -> list[tuple[str, int, str, str]]:
    """(file, line, reference, what is wrong) for each reference in `texts` (path to content) that does not resolve.
    `paths` is every file that exists. A path is tried beside the file that names it (`./` and `../` resolved), from the
    repo root, and from web/, which the site serves as its root. A `?query` after the path, as in an import ending in
    `.md?raw`, is not part of it."""
    heads: dict[str, list[str]] = {}
    problems = []
    for path, text in texts.items():
        if path in DOC_SKIP_FILES or path.startswith(DOC_SKIP_DIRS) or not path.endswith(DOC_SUFFIXES):
            continue
        here = path.rsplit("/", 1)[0] + "/" if "/" in path else ""
        for m in DOC_REF.finditer(re.sub(r"https?://\S+", lambda u: " " * len(u[0]), text)):
            ref, anchor, title = m[1], m[2], m[3]
            target = next((c for c in (posixpath.normpath(here + ref), ref, "web/" + ref) if c in paths), None)
            line = line_of(text, m.start())
            shown = m[0].strip()
            if target is None:
                problems.append((path, line, shown, f"no file `{ref}`"))
            elif anchor or title:
                if target not in heads:
                    heads[target] = headings_of(texts.get(target, ""))
                if anchor and unquote(anchor) not in slugs_of(heads[target]):
                    problems.append((path, line, shown, f"`{target}` has no heading with the anchor `#{anchor}`"))
                elif title and not any(h.lower().startswith(title.strip().lower()) for h in heads[target]):
                    problems.append((path, line, shown, f"`{target}` has no heading \"{title}\""))
    return problems


def tracked_files() -> list[str]:
    proc = run(["git", "ls-files", "-z"])
    if proc.returncode:
        raise ToolError(f"git ls-files failed: {proc.stderr.strip()[-400:]}")
    return [p for p in proc.stdout.split("\0") if p and (ROOT / p).is_file()]


def scan_doc_links() -> Scan:
    files = tracked_files()
    texts = {}
    for p in files:
        if p.endswith(DOC_SUFFIXES) and not p.startswith(DOC_SKIP_DIRS):
            texts[p] = read(p)
    scan = Scan()
    for path, line, shown, why in doc_link_problems(texts, set(files)):
        scan.add(f"{path} | {shown}", f"{path}:{line}", why)
    return scan


# -- fork ledger ---------------------------------------------------------------------------------------------------

USACIV_PATH = Path(__file__).with_name("usaciv-files.json")
FORK_PATH = "FORK.md"


def fork_rows(fork_text: str) -> set[str]:
    """Every path named in the Files column of FORK.md's table."""
    rows: set[str] = set()
    for line in fork_text.splitlines():
        cells = line.split("|")
        if line.startswith("| `") and len(cells) > 3:
            rows.update(re.findall(r"`([^`]+)`", cells[2]))
    return rows


def unrecorded_edits(upstream: dict[str, str], now: dict[str, str | None], fork_text: str) -> list[str]:
    """Paths of the import that differ from it now (`now` maps a path to its sha256, None when deleted) and that no
    row of FORK.md names."""
    rows = fork_rows(fork_text)
    return sorted(p for p, digest in upstream.items() if now.get(p) != digest and p not in rows)


def scan_fork_ledger() -> Scan:
    upstream = json.loads(USACIV_PATH.read_text())["files"]
    now = {}
    for p in upstream:
        f = ROOT / p
        now[p] = hashlib.sha256(f.read_bytes()).hexdigest() if f.is_file() else None
    scan = Scan()
    for p in unrecorded_edits(upstream, now, read(FORK_PATH)):
        scan.add(p, f"{p}:1", f"differs from the usaciv import and has no row in {FORK_PATH}")
    return scan


# -- keep in sync --------------------------------------------------------------------------------------------------

# A comment that ties one file to another by promise. "in sync", "must match" and "mirror of" are the promise itself;
# "same as" and "copy of" count only when a source file is named after them, which keeps "same as before" out.
SYNC = re.compile(
    r"\bin[ -]sync\b|\bin[ -]step with\b|\bmust (?:match|equal|agree)\b|\bmirror of\b"
    r"|\bmirror(?:s|ed)?\b[^.\n]{0,60}\b[\w/-]+\.(?:js|py)\b"
    r"|\b(?:same|identical)\b[^.\n]{0,30}\b(?:as|in|with)\b[^.\n]{0,40}\b[\w/-]+\.(?:js|py)\b"
    r"|\b(?:copy|copied|duplicated?)\b[^.\n]{0,20}\b(?:of|from)\b[^.\n]{0,40}\b[\w/-]+\.(?:js|py)\b",
    re.IGNORECASE,
)


def synced_in(text: str) -> list[tuple[int, str]]:
    return [(n, re.sub(r"\s+", " ", line).strip()) for n, line in enumerate(text.splitlines(), 1) if SYNC.search(line)]


def scan_sync() -> Scan:
    scan = Scan()
    for path in source_files((*JS_ROOTS, *PY_ROOTS), (".js", ".py")):
        if is_test_support(path):
            continue
        for line, shape in synced_in(read(path)):
            scan.add(f"{path} | {shape}", f"{path}:{line}", shape)
    return scan


# -- two clocks ----------------------------------------------------------------------------------------------------

TWO_CLOCK_ROOTS = ("web/js",)
CLOCK = r"(?:[\w$]+\.)*(?:performance|Date)\.now\(\)"
CLOCK_NAME = re.compile(rf"(?<![\w$.])(?:(const|let|var)\s+)?((?:[\w$]+\.)*[\w$]+)\s*=(?![=>])\s*{CLOCK}")
TIMER = re.compile(r"\bset(?:Timeout|Interval)\s*\(")
TERM = r"[\w$.]+(?:\(\))?"
NOT_FUNCTION = {"if", "for", "while", "switch", "catch", "with"}
REGEX_AFTER = {"return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await"}


def code_only(text: str) -> str:
    """`text` with the insides of comments, strings, template text and regex literals blanked, offsets and lines kept."""
    out = list(text)
    n, i = len(text), 0
    templates: list[int] = []  # brace depth inside each open `${`
    prev, word = "", ""

    def blank(a: int, b: int) -> None:
        for k in range(a, min(b, n)):
            if out[k] != "\n":
                out[k] = " "

    def skip(j: int, stop) -> int:
        while j < n and not stop(j):
            j += 2 if text[j] == "\\" else 1
        return j

    while i < n:
        c = text[i]
        if text.startswith("//", i):
            j = skip(i, lambda k: text[k] == "\n")
            blank(i, j)
            i = j
        elif text.startswith("/*", i):
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            blank(i, j)
            i = j
        elif c in "'\"":
            j = skip(i + 1, lambda k: text[k] in (c, "\n"))
            blank(i + 1, j)
            i, prev = j + 1, c
        elif c == "`" or (c == "}" and templates and templates[-1] == 0):
            if c == "}":
                templates.pop()
            j = skip(i + 1, lambda k: text[k] == "`" or text.startswith("${", k))
            blank(i + 1, j)
            if text.startswith("${", j):
                templates.append(0)
                i, prev = j + 2, "{"
            else:
                i, prev = j + 1, "`"
        elif c == "/" and (not prev or prev in "(,=:[!&|?{};+-*%<>~^" or (prev.isalpha() and word in REGEX_AFTER)):
            in_class, j = False, i + 1
            while j < n and text[j] != "\n" and (in_class or text[j] != "/"):
                in_class = (in_class or text[j] == "[") and text[j] != "]"
                j += 2 if text[j] == "\\" else 1
            blank(i + 1, j)
            i, prev = j + 1, ")"
        else:
            if templates and c in "{}":
                templates[-1] += 1 if c == "{" else -1
            if not c.isspace():
                word = word + c if (c.isalnum() or c in "_$") and (prev.isalnum() or prev in "_$") else c
                prev = c
            i += 1
    return "".join(out)


def function_bodies(code: str) -> list[tuple[int, int]]:
    """(start, end) of every `{ … }` that is a function body: after `=>`, or after the `(…)` of a function or method."""
    opens: dict[int, int] = {}
    stack: list[int] = []
    spans = []
    for i, c in enumerate(code):
        if c in "({":
            stack.append(i)
        elif c in ")}" and stack:
            start = stack.pop()
            opens[i] = start
            if c == "}":
                j = start - 1
                while j >= 0 and code[j].isspace():
                    j -= 1
                if j > 0 and code[j - 1:j + 1] == "=>":
                    spans.append((start, i))
                elif j >= 0 and code[j] == ")" and j in opens:
                    name = re.search(r"([\w$]+)\s*\*?\s*$", code[max(0, opens[j] - 80):opens[j]])
                    if name and name[1] not in NOT_FUNCTION:
                        spans.append((start, i))
    return spans


def two_clocks_in(text: str) -> list[tuple[int, str]]:
    """(line, comparison) for each comparison of a clock read whose function also waits on setTimeout or setInterval.
    A clock read is `performance.now()`, `Date.now()`, or the exact access path the module assigns one of them to:
    `const now = …` makes `now` a clock, `this.lastTap = …` makes `this.lastTap` one, and a bare `start = …` that no
    `const`, `let` or `var` declares (a class field) also makes `this.start` one. `settings.now` is not `now`."""
    code = code_only(text)
    paths = set()
    for m in CLOCK_NAME.finditer(code):
        paths.add(m[2])
        if not m[1] and "." not in m[2]:
            paths.add(f"this.{m[2]}")
    alias = "|".join(re.escape(p) for p in sorted(paths, key=len, reverse=True))
    clock = rf"(?:{CLOCK}|(?<![\w$.])(?:{alias})\b(?!\s*\())" if paths else CLOCK
    side = rf"(?:{clock}(?:\s*[-+]\s*{TERM})?|{TERM}\s*[-+]\s*{clock})"
    decision = re.compile(rf"(?<![\w$.]){side}\s*(?:<=|>=|<(?!<)|>(?!>))|(?<![=<>])(?:<=|>=|<|>)\s*{side}(?![\w$.(])")
    bodies = function_bodies(code)
    found = []
    for m in decision.finditer(code):
        start, end = min(((s, e) for s, e in bodies if s < m.start() < e), key=lambda b: b[1] - b[0], default=(0, len(code)))
        if TIMER.search(code, start, end):
            found.append((line_of(text, m.start()), re.sub(r"\s+", " ", m.group()).strip()))
    return found


def scan_two_clocks() -> Scan:
    scan = Scan()
    for path in source_files(TWO_CLOCK_ROOTS, (".js",)):
        if is_test_support(path):
            continue
        for line, shape in two_clocks_in(read(path)):
            scan.add(f"{path} | {shape}", f"{path}:{line}", f"`{shape}` reads the clock in a function that also waits on a timer")
    return scan


SCANS = {"copies": scan_copies, "owned-rules": scan_owned, "swallowed-errors": scan_swallowed, "file-size": scan_sizes, "dead-code": scan_dead,
         "cron-weekdays": scan_cron_weekdays, "doc-links": scan_doc_links, "fork-ledger": scan_fork_ledger,
         "keep-in-sync": scan_sync, "two-clocks": scan_two_clocks}

# -- baseline and verdict ------------------------------------------------------------------------------------------


def load_baseline() -> dict:
    return json.loads(BASELINE_PATH.read_text()) if BASELINE_PATH.exists() else {}


def budgets(baseline: dict, rule: str) -> tuple[dict[str, int], int]:
    """The per-key allowance and the allowance for a key the baseline does not name. A rule in NO_BASELINE has none."""
    if rule in NO_BASELINE:
        return {}, 0
    if rule == "file-size":
        entry = baseline.get("file-size", {})
        return entry.get("files", {}), entry.get("default", DEFAULT_CEILING)
    return baseline.get(rule, {}), 0


def judge(rule: str, scan: Scan, baseline: dict) -> tuple[list[str], list[str]]:
    allowed, default = budgets(baseline, rule)
    fails, warns = [], []
    for key in sorted(scan.found):
        limit = allowed.get(key, default)
        if scan.found[key] <= limit:
            continue
        for i, (where, detail) in enumerate(scan.sites[key]):
            if rule == "file-size":
                detail = f"{scan.found[key]} lines, budget {limit}"
            elif i == 0 and limit:
                detail += f" [found {scan.found[key]}, baseline allows {limit}]"
            fails.append(f"FAIL {rule}  {where}  {detail}")
    if fails:
        fails.append(f"     fix: {FIXES[rule]}")
    for key in sorted(allowed):
        have = scan.found.get(key, 0)
        if have >= allowed[key]:
            continue
        what = f"delete the entry `{key}`" if not have else f"lower `{key}` from {allowed[key]} to {have}"
        warns.append(f"WARN {rule}  {BASELINE_REL}  baseline no longer matches: {what} (or run `python3 scripts/guards.py --prune`)")
    return fails, warns


def pruned(rule: str, scan: Scan, baseline: dict) -> dict:
    allowed, default = budgets(baseline, rule)
    kept = {k: min(limit, scan.found[k]) for k, limit in allowed.items() if scan.found.get(k)}
    return {"default": default, "files": kept} if rule == "file-size" else kept


def fresh(rule: str, scan: Scan, baseline: dict) -> dict:
    if rule == "file-size":
        return {"default": baseline.get("file-size", {}).get("default", DEFAULT_CEILING),
                "files": {p: scan.found[p] for p in NAMED_BUDGETS}}
    return {k: n for k, n in sorted(scan.found.items()) if not k.endswith(f" | {UNREACHABLE}")}


def write_baseline(baseline: dict) -> None:
    BASELINE_PATH.write_text(json.dumps({r: baseline[r] for r in RULES if r in baseline}, indent=2) + "\n")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", help=f"comma-separated rules to run, from: {', '.join(RULES)}")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--prune", action="store_true", help="lower or delete baseline entries the code has outgrown")
    mode.add_argument("--rebaseline", action="store_true", help="write the baseline from the code as it is now (first setup only)")
    args = ap.parse_args()

    rules = tuple(args.only.split(",")) if args.only else RULES
    unknown = set(rules) - set(RULES)
    if unknown:
        ap.error(f"unknown rule {', '.join(sorted(unknown))}")

    started = time.monotonic()
    timings: dict[str, float] = {}

    def timed(rule: str) -> Scan:
        t0 = time.monotonic()
        try:
            return SCANS[rule]()
        finally:
            timings[rule] = time.monotonic() - t0

    try:
        with ThreadPoolExecutor(len(rules)) as pool:
            futures = {r: pool.submit(timed, r) for r in rules}
            scans = {r: f.result() for r, f in futures.items()}
    except ToolError as e:
        print(f"ERROR guards could not run: {e}")
        return 2

    baseline = load_baseline()
    if args.rebaseline or args.prune:
        build = fresh if args.rebaseline else pruned
        for rule in (r for r in rules if r not in NO_BASELINE):
            baseline[rule] = build(rule, scans[rule], baseline)
        write_baseline(baseline)
        print(f"wrote {BASELINE_REL}")
        return 0

    failed = False
    for rule in rules:
        fails, warns = judge(rule, scans[rule], baseline)
        for line in (*fails, *warns):
            print(line)
        failed |= bool(fails)
        allowed, _ = budgets(baseline, rule)
        print(f"  {'failed' if fails else 'ok    '} {rule:<17} {len(allowed)} baseline entries, {len(warns)} stale, {timings[rule]:.1f}s")
    print(f"guards {'failed' if failed else 'passed'} in {time.monotonic() - started:.1f}s")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
