#!/usr/bin/env python3
"""timeline.py RUNDIR -> RUNDIR/timeline.json + RUNDIR/timeline.md (+ RUNDIR/stuck/sayNN.png for human runs).

Human: one step per action event (click, goto, scroll, ...; an explicit `hb look` also counts), with the
`say` lines since the previous action, and the screenshot shown after it (the look that follows).
Says after the last action become a final say-only step. Failed commands (kind=error) are steps with no shot.
For every say flagged STUCK / GIVE UP, the most recent shot before it is copied to stuck/sayNN.png
(NN = 1-based ordinal among those says).

Agent: one step per tool call with preceding narration, command, 300-char output excerpt, flags.

Both: the tester's final assistant message (debrief) is appended verbatim.
"""
import json
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from vuglib import agent_steps, attach_owner, flags, owner_entries, read_json, read_jsonl, resolve_in_run

ACTIONS = {"click", "dblclick", "hover", "drag", "fill", "type", "key", "scroll", "goto", "back", "reload", "closetab", "wait"}
EXCERPT = 300


def describe(e):
    k = e["kind"]
    if k in ("click", "dblclick", "hover"):
        lab = f' "{e["label"]}"' if e.get("label") else ""
        return f'{k}{lab} at ({e.get("x")},{e.get("y")})'
    if k == "drag":
        return f'drag ({e["x1"]},{e["y1"]}) -> ({e["x2"]},{e["y2"]})'
    if k == "fill":
        lab = f' "{e["label"]}"' if e.get("label") else ""
        return f'fill{lab} with {e.get("text", "")!r}'
    if k == "type":
        return f'type {e.get("text", "")!r}'
    if k == "key":
        return f'key {e.get("key")}'
    if k == "scroll":
        return f'scroll {e.get("direction")} {e.get("amount")}px'
    if k == "goto":
        return f'goto {e.get("url")}'
    if k == "wait":
        return f'wait {e.get("secs")}s'
    if k == "look":
        return "look (no action)"
    if k == "error":
        return f'error on `{e.get("cmd")}`: {e.get("error")}'
    return k


def rel_shot(rundir, shot):
    if not shot:
        return None
    p = resolve_in_run(rundir, shot, "shots")
    try:
        return str(p.resolve().relative_to(rundir.resolve()))
    except ValueError:
        return str(p)


def human(rundir):
    events = read_jsonl(rundir / "events.jsonl")
    steps, pending_says, pending_action = [], [], None
    last_shot, last_say_t = None, 0
    stuck_says, unbound = [], []  # says flagged STUCK/GIVE UP; those not yet attached to a step

    def new_step(e, kind, says):
        s = {"n": len(steps) + 1, "t": e["t"], "kind": kind, "action": describe(e), "says": says,
             "say": "\n".join(says), "shot": None, "flags": flags("\n".join(says))}
        steps.append(s)
        return s

    for e in events:
        k = e["kind"]
        if k == "say":
            pending_says.append(e["text"])
            last_say_t = e["t"]
            f = flags(e["text"])
            if f["stuck"] or f["giveup"]:
                ss = {"n": len(stuck_says) + 1, "t": e["t"], "text": e["text"], "shot": last_shot, "step": None}
                stuck_says.append(ss)
                unbound.append(ss)
            continue
        if k == "look":
            last_shot = rel_shot(rundir, e.get("shot")) or last_shot
            if pending_action is not None and pending_action["shot"] is None:
                pending_action["shot"] = last_shot
                pending_action = None
            else:
                s = new_step(e, "look", pending_says)
                s["shot"] = last_shot
                pending_says = []
                pending_action = None
                _bind(unbound, s)
            continue
        if k in ACTIONS or k == "error":
            s = new_step(e, k, pending_says)
            pending_says = []
            pending_action = s if k != "error" else None
            _bind(unbound, s)
    if pending_says:  # STUCK / GIVE UP / DONE said with no action after it
        s = new_step({"t": last_say_t, "kind": "say"}, "say", pending_says)
        s["action"] = "(no further action)"
        s["shot"] = last_shot
        _bind(unbound, s)

    outdir = rundir / "stuck"
    for ss in stuck_says:
        if ss["shot"]:
            outdir.mkdir(exist_ok=True)
            dest = outdir / f'say{ss["n"]:02d}.png'
            shutil.copyfile(rundir / ss["shot"], dest)
            ss["copied_to"] = str(dest.relative_to(rundir))
        else:
            ss["copied_to"] = None
    return steps, stuck_says


def _bind(unbound, step):
    for ss in unbound:
        ss["step"] = step["n"]
    unbound.clear()


def agent(rundir):
    steps, debrief = agent_steps(rundir)
    leftovers = attach_owner(steps, owner_entries(rundir))
    out = []
    for i, s in enumerate(steps, 1):
        o = s["output"]
        d = {"n": i, "narration": s["narration"], "tool": s["tool"], "command": s["command"],
             "output_excerpt": o[:EXCERPT] + ("…" if len(o) > EXCERPT else ""), "flags": s["flags"]}
        if "owner" in s:
            d["owner"] = s["owner"]
        out.append(d)
    return out, debrief, leftovers


def final_message(rundir):
    return agent_steps(rundir)[1]


def flagline(f):
    return " ".join(f"**{k.upper().replace('GIVEUP', 'GIVE UP')}**" for k, v in f.items() if v)


def write_md(rundir, tl):
    L = [f'# Timeline {tl["id"]} ({tl["path"]} path, {tl["model"]})', ""]
    if tl["path"] == "human":
        for s in tl["steps"]:
            L.append(f'## {s["n"]}. t={s["t"]}s  {s["action"]}  {flagline(s["flags"])}'.rstrip())
            for say in s["says"]:
                L.append(f"> {say}")
            if s["shot"]:
                L.append(f'\nshot: `{s["shot"]}`')
            L.append("")
        if tl["stuck_says"]:
            L += ["## Stuck screenshots", ""]
            for ss in tl["stuck_says"]:
                L.append(f'- say{ss["n"]:02d} (t={ss["t"]}s, step {ss["step"]}): {ss["text"]} -> `{ss["copied_to"]}`')
            L.append("")
    else:
        for s in tl["steps"]:
            L.append(f'## {s["n"]}. {s["tool"]}  {flagline(s["flags"])}'.rstrip())
            if s["narration"]:
                L += [s["narration"], ""]
            L += ["```", f'$ {s["command"]}', "```"]
            if "owner" in s:
                L += [f'> owner message: {s["owner"]["message"]}', f'> owner reply: {s["owner"]["reply"]}']
            L += ["output:", "```", s["output_excerpt"], "```", ""]
    L += ["## Debrief (tester's final message, verbatim)", "", tl["debrief"] or "(no final message)", ""]
    (rundir / "timeline.md").write_text("\n".join(L))


def main():
    rundir = Path(sys.argv[1]).resolve()
    meta = read_json(rundir / "meta.json", {})
    path = meta.get("path") or ("human" if (rundir / "events.jsonl").exists() else "agent")
    tl = {"id": meta.get("id", rundir.name), "path": path, "model": meta.get("model", "?")}
    if path == "human":
        tl["steps"], tl["stuck_says"] = human(rundir)
        tl["debrief"] = final_message(rundir)
    else:
        tl["steps"], tl["debrief"], tl["owner_unmatched"] = agent(rundir)
    (rundir / "timeline.json").write_text(json.dumps(tl, indent=2, ensure_ascii=False))
    write_md(rundir, tl)
    st = sum(1 for s in tl["steps"] if s["flags"]["stuck"])
    gu = sum(1 for s in tl["steps"] if s["flags"]["giveup"])
    dn = sum(1 for s in tl["steps"] if s["flags"]["done"])
    print(f'{rundir}/timeline.md: {len(tl["steps"])} steps, stuck={st} giveup={gu} done={dn}, debrief {len(tl["debrief"])} chars')


if __name__ == "__main__":
    main()
