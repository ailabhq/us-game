"""Shared helpers for the evidence and tester post-processing scripts (stdlib only)."""
import json
import re
import shutil
import subprocess
from pathlib import Path

FFMPEG = shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"
FFPROBE = shutil.which("ffprobe") or "/opt/homebrew/bin/ffprobe"

STUCK_RE = re.compile(r"\bSTUCK\b")
GIVEUP_RE = re.compile(r"\bGIVE UP\b")
DONE_RE = re.compile(r"^\W*DONE\b", re.M)


def read_json(path, default=None):
    p = Path(path)
    if not p.exists():
        return default
    return json.loads(p.read_text())


def read_jsonl(path):
    out = []
    p = Path(path)
    if not p.exists():
        return out
    for line in p.read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            pass  # a truncated last line must not kill post-processing
    return out


def flags(text):
    text = text or ""
    return {
        "stuck": bool(STUCK_RE.search(text)),
        "giveup": bool(GIVEUP_RE.search(text)),
        "done": bool(DONE_RE.search(text)),
    }


def duration(path):
    r = subprocess.run(
        [FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
        capture_output=True, text=True, check=True,
    )
    return float(r.stdout.strip())


def resolve_in_run(rundir, recorded, sub):
    """Recorded paths may be absolute or relative to another cwd; fall back to RUNDIR/<sub>/<basename>."""
    p = Path(recorded)
    if p.exists():
        return p
    alt = Path(rundir) / sub / p.name
    return alt if alt.exists() else p


# ---------- agent transcript ----------

def text_of(content):
    if isinstance(content, str):
        return content
    return "\n".join(c.get("text", "") for c in content or [] if c.get("type") == "text")


def agent_steps(rundir):
    """Return (steps, debrief).

    step = {narration, tool, command, output, flags}; one per tool call, in transcript order.
    Assistant text that precedes a call is its narration; text-only assistant messages that are not
    the last assistant message are carried into the next step's narration.
    debrief = text of the last assistant message that has no tool calls ('' if run ended on a call).
    """
    events = read_jsonl(Path(rundir) / "run.jsonl")
    results = {}
    for ev in events:
        if ev.get("type") == "tool_execution_end":
            results[ev["toolCallId"]] = text_of((ev.get("result") or {}).get("content"))
    for ev in events:  # fallback for runs that lost tool_execution_end
        m = ev.get("message") if ev.get("type") == "message_end" else None
        if m and m.get("role") == "toolResult":
            results.setdefault(m.get("toolCallId"), text_of(m.get("content")))

    msgs = [e["message"] for e in events if e.get("type") == "message_end" and e["message"].get("role") == "assistant"]
    last_idx = len(msgs) - 1
    steps, carry, debrief = [], [], ""
    for i, m in enumerate(msgs):
        content = m.get("content") or []
        texts = [c["text"] for c in content if c.get("type") == "text" and c.get("text", "").strip()]
        calls = [c for c in content if c.get("type") == "toolCall"]
        if not calls:
            if i == last_idx:
                debrief = "\n".join(texts)
            else:
                carry += texts
            continue
        narration = "\n".join(carry + texts)
        carry = []
        for j, c in enumerate(calls):
            a = c.get("arguments") or {}
            cmd = a.get("command") if isinstance(a, dict) and isinstance(a.get("command"), str) else json.dumps(a, ensure_ascii=False)
            narr = narration if j == 0 else ""
            steps.append({
                "narration": narr,
                "tool": c.get("name", ""),
                "command": cmd,
                "output": results.get(c.get("id"), "(no result recorded)"),
                "flags": flags(narr),
            })
    return steps, debrief


def owner_entries(rundir):
    return read_jsonl(Path(rundir) / "owner.jsonl")


OWNER_CMD_RE = re.compile(r"(^|[\s;&|(])owner\s")


def attach_owner(steps, owner):
    """Pair owner.jsonl entries with the bash calls that invoked `owner ...`, in order.
    Sets step['owner'] = {message, reply}. Returns entries that found no call."""
    it = iter(owner)
    for s in steps:
        if s["tool"] == "bash" and OWNER_CMD_RE.search(s["command"]):
            e = next(it, None)
            if e is not None:
                s["owner"] = {"message": e.get("message", ""), "reply": e.get("reply", "")}
    return list(it)
