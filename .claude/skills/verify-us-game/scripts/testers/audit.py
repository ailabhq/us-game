#!/usr/bin/env python3
"""audit.py RUNDIR... : flags tester transcripts that stepped outside the human affordances.

A human/owner tester may run only `hb`, `sleep` and `echo`, and read only its own shots. Any tester that names the
checkout, the lane folder, the evidence root or the harness is contaminated: void the run. Prints one line per run
and one indented line per flag.
"""
import json
import re
import sys
from pathlib import Path

for rd in (Path(p).resolve() for p in sys.argv[1:]):
    meta = json.loads((rd / "meta.json").read_text())
    shots = str(rd / "shots")
    env_file = Path("/tmp/verify-us-game") / meta["lane"] / "lane.env"
    lane_env = dict(ln.split("=", 1) for ln in env_file.read_text().split("\n") if "=" in ln) if env_file.exists() else {}
    forbidden = [re.escape(p) for p in (lane_env.get("REPO"), "/tmp/verify-us-game", "verify-us-game/scripts", "/.local/share/verify-us-game") if p]
    flags, calls = [], 0
    for line in open(rd / "run.jsonl"):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if e.get("type") != "tool_execution_start":
            continue
        calls += 1
        name, args = e["toolName"], e.get("args", {})
        if name == "read":
            p = str(args.get("path", ""))
            if not (p.startswith(shots) or re.search(r"(^|/)shots/\d+\.png$", p)):
                flags.append(f"read {p}")
        elif name == "bash":
            c = args.get("command", "")
            if meta["path"] != "agent":
                bad = [s for s in re.split(r"[;&|\n]+", c) if s.strip() and not re.match(r"\s*(hb\b|sleep\b|echo\b)", s)]
                if bad:
                    flags.append(f"bash {c[:160]!r}")
            c_wo_home = c.replace(str(rd / "home"), "")
            if forbidden and re.search("|".join(forbidden), c_wo_home):
                flags.append(f"harness/repo path {c[:160]!r}")
    print(f"{rd.name}: {calls} tool calls, {len(flags)} flags")
    for f in flags:
        print("   ", f)
