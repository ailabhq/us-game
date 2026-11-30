import json
import re
import sys
from pathlib import Path

SIGNIN = re.compile(r"Sign in with GitHub|Sign in →|Sign in$")
rows = []
for rd in map(Path, sys.argv[1:]):
    ev = [json.loads(l) for l in open(rd / "events.jsonl")]
    meta = json.loads((rd / "meta.json").read_text())
    acts = [e for e in ev if e["kind"] not in ("look", "say", "start", "shutdown", "wait", "error")]
    first_signin = next((i for i, e in enumerate(acts) if SIGNIN.search(e.get("label") or "")), None)
    done = next((e["t"] for e in ev if e["kind"] == "say" and e["text"].startswith("DONE")), None)
    stuck_says = sum(1 for e in ev if e["kind"] == "say" and "STUCK" in e["text"])
    deb = json.loads((rd / "timeline.json").read_text()).get("debrief", "") if (rd / "timeline.json").exists() else ""
    stuck_deb = len(re.findall(r"\bstuck\b", deb, re.I))
    rows.append((rd.name, meta.get("variant", "off"), len(acts), first_signin, round(done) if done else None, stuck_says, stuck_deb))
print("| run | variant | actions | actions before sign-in click | seconds to DONE | STUCK says | 'stuck' in debrief |")
print("|---|---|---|---|---|---|---|")
for r in rows:
    print("| " + " | ".join("—" if v is None else str(v) for v in r) + " |")
