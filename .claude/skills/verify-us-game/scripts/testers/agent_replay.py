#!/usr/bin/env python3
"""agent_replay.py RUNDIR -> RUNDIR/replay.html, RUNDIR/walkthrough.mp4, RUNDIR/stuck/stepNN.png

Terminal-style replay of an agent transcript (run.jsonl + owner.jsonl).
Per step: narration (white), `$ command` (green), output (grey, 25 lines max), or a magenta box for owner
messages. Thinking blocks are never shown. STUCK / GIVE UP / DONE lines are highlighted.
The last step is the tester's final message (debrief), shown like narration.
replay.html autoplays on its own; the recorder opens it as replay.html#manual and drives it step by step.
"""
import html
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from playwright.sync_api import sync_playwright
from vuglib import FFMPEG, agent_steps, attach_owner, duration, owner_entries, read_json, read_jsonl

MAX_OUT_LINES = 25
MAX_LINE = 240
W, H = 1280, 800

CSS = """
*{box-sizing:border-box}
html,body{margin:0;background:#0d1117;color:#f0f3f6;font:15px/1.45 Menlo,Monaco,'SF Mono',Consolas,monospace}
#hdr{position:fixed;top:0;left:0;right:0;height:44px;background:#161b22;border-bottom:1px solid #30363d;
 display:flex;align-items:center;padding:0 22px;font-size:16px;color:#c9d1d9;z-index:10;letter-spacing:.2px}
#wrap{padding:60px 22px 36px}
.step{display:none;margin:0 0 18px;padding:0 0 14px;border-bottom:1px solid #21262d}
.step.on{display:block;animation:fade .25s ease-out}
@keyframes fade{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
.num{color:#6e7681;font-size:12px;margin-bottom:4px}
.narr{color:#fff;white-space:pre-wrap;word-break:break-word;margin-bottom:8px}
.narr .ln{display:block;padding:1px 6px;margin:0 -6px}
.ln.stuck{background:#8b1a1a}
.ln.giveup{background:#b35900}
.ln.done{background:#1a7f37}
.cmd{color:#3fb950;white-space:pre-wrap;word-break:break-all;margin-bottom:6px}
.out{color:#8b949e;white-space:pre-wrap;word-break:break-all}
.more{color:#6e7681;font-style:italic}
.owner{margin:8px 0 0;padding:10px 14px;border:2px solid #d946ef;border-radius:6px;background:#2d0a2e;color:#f5d0fe;white-space:pre-wrap;word-break:break-word}
.owner b{color:#f0abfc}
.final .tag{display:inline-block;background:#30363d;color:#c9d1d9;padding:1px 8px;border-radius:3px;font-size:12px;margin-bottom:6px}
"""

JS = """
const MODEL=%s;
const hdr=document.getElementById('hdr');
const steps=[...document.querySelectorAll('.step')];
const N=steps.length;
function showStep(k,instant){
  steps.forEach((s,i)=>s.classList.toggle('on',i<k));
  hdr.textContent=MODEL+' \\u00b7 agent path \\u00b7 step '+k+'/'+N;
  if(k<1)return;
  const el=steps[k-1], r=el.getBoundingClientRect(), top=r.top+scrollY, vh=innerHeight;
  const t=(r.height>vh-90)?top-56:top+r.height-vh+24;
  scrollTo({top:Math.max(0,t),behavior:instant?'instant':'smooth'});
}
window.showStep=showStep;
showStep(0,true);
if(!location.hash.includes('manual')){
  let k=0;
  (function next(){ if(k>=N)return; showStep(++k); setTimeout(next,+steps[k-1].dataset.dwell*1000); })();
}
"""


def hl_class(line):
    if re.search(r"\bSTUCK\b", line):
        return "stuck"
    if re.search(r"\bGIVE UP\b", line):
        return "giveup"
    if re.match(r"^\W*DONE\b", line):
        return "done"
    return ""


def narr_html(text):
    out = []
    for line in text.split("\n"):
        c = hl_class(line)
        out.append(f'<span class="ln {c}">{html.escape(line) or "&nbsp;"}</span>')
    return "".join(out)


def clip_lines(text, limit):
    lines = text.rstrip("\n").split("\n")
    lines = [l if len(l) <= MAX_LINE else l[:MAX_LINE] + " …" for l in lines]
    more = max(0, len(lines) - limit)
    return lines[:limit], more


def dwell_for(shown_lines, narr_len):
    return min(5.0, max(2.2, 2.2 + 0.05 * shown_lines + 0.004 * narr_len))


def build(rundir):
    meta = read_json(rundir / "meta.json", {})
    steps, debrief = agent_steps(rundir)
    leftovers = attach_owner(steps, owner_entries(rundir))
    if leftovers:
        print(f"warning: {len(leftovers)} owner.jsonl entries had no matching `owner` call", file=sys.stderr)
    model = meta.get("model")
    if not model:
        for ev in read_jsonl(rundir / "run.jsonl"):
            m = ev.get("message") or {}
            if ev.get("type") == "message_end" and m.get("role") == "assistant" and m.get("model"):
                model = m["model"]
                break
    model = model or "unknown-model"

    blocks, dwells, flagged = [], [], []
    for i, s in enumerate(steps, 1):
        parts = [f'<div class="num">step {i}</div>']
        if s["narration"]:
            parts.append(f'<div class="narr">{narr_html(s["narration"])}</div>')
        prefix = "$ " if s["tool"] == "bash" else f'[{s["tool"]}] '
        cmd_lines, cmd_more = clip_lines(s["command"], MAX_OUT_LINES)
        cmd = html.escape(prefix + "\n".join(cmd_lines))
        if cmd_more:
            cmd += f'\n<span class="more">… {cmd_more} more lines</span>'
        parts.append(f'<div class="cmd">{cmd}</div>')
        shown = len(cmd_lines)
        if "owner" in s:
            o = s["owner"]
            parts.append(
                f'<div class="owner"><b>agent → owner:</b> {html.escape(o["message"])}\n'
                f'<b>owner → agent:</b> {html.escape(o["reply"])}</div>'
            )
            shown += 3
        else:
            out_lines, more = clip_lines(s["output"], MAX_OUT_LINES)
            body = html.escape("\n".join(out_lines))
            if more:
                body += f'\n<span class="more">… {more} more lines</span>'
            parts.append(f'<div class="out">{body}</div>')
            shown += len(out_lines) + (1 if more else 0)
        blocks.append(f'<div class="step" id="s{i}" data-dwell="{dwell_for(shown, len(s["narration"])):.2f}">{"".join(parts)}</div>')
        dwells.append(dwell_for(shown, len(s["narration"])))
        if s["flags"]["stuck"] or s["flags"]["giveup"]:
            flagged.append(i)
    if debrief:
        i = len(steps) + 1
        blocks.append(
            f'<div class="step final" id="s{i}" data-dwell="5.00"><div class="num">final message</div>'
            f'<div class="tag">DEBRIEF</div><div class="narr">{narr_html(debrief)}</div></div>'
        )
        dwells.append(min(5.0, max(2.2, 2.2 + 0.004 * len(debrief))))
        if re.search(r"\bSTUCK\b|\bGIVE UP\b", debrief):
            flagged.append(i)
    model_js = json.dumps(model).replace("</", "<\\/")
    doc = (
        f'<!doctype html><html><head><meta charset="utf-8"><title>{html.escape(meta.get("id", rundir.name))} replay</title>'
        f"<style>{CSS}</style><noscript><style>.step{{display:block}}</style></noscript></head><body>"
        f'<div id="hdr"></div><div id="wrap">{"".join(blocks)}</div>'
        f"<script>{JS % model_js}</script></body></html>"
    )
    (rundir / "replay.html").write_text(doc)
    return len(blocks), dwells, flagged


def record(rundir, n, dwells, flagged):
    url = (rundir / "replay.html").resolve().as_uri() + "#manual"
    stuck_dir = rundir / "stuck"
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport={"width": W, "height": H}, record_video_dir=tmp,
                                  record_video_size={"width": W, "height": H})
        page = ctx.new_page()
        page.goto(url)
        page.wait_for_timeout(1200)  # hold on the empty header, covers recorder warm-up
        for k in range(1, n + 1):
            page.evaluate("k => showStep(k)", k)
            page.wait_for_timeout(int(dwells[k - 1] * 1000))
        page.wait_for_timeout(2500)
        vpath = page.video.path()
        ctx.close()

        if flagged:
            stuck_dir.mkdir(exist_ok=True)
            shot_ctx = browser.new_context(viewport={"width": W, "height": H})
            sp = shot_ctx.new_page()
            sp.goto(url)
            for k in flagged:
                sp.evaluate("k => showStep(k, true)", k)
                sp.wait_for_timeout(450)  # fade-in
                sp.screenshot(path=str(stuck_dir / f"step{k:02d}.png"))
            shot_ctx.close()
        browser.close()

        out = rundir / "walkthrough.mp4"
        subprocess.run(
            [FFMPEG, "-y", "-v", "error", "-i", str(vpath), "-r", "25", "-c:v", "libx264", "-preset", "veryfast",
             "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", str(out)],
            check=True,
        )
    return out


def main():
    rundir = Path(sys.argv[1]).resolve()
    n, dwells, flagged = build(rundir)
    if n == 0:
        sys.exit("no steps in run.jsonl")
    out = record(rundir, n, dwells, flagged)
    print(f"{out}: {duration(out):.2f}s, {n} steps, stuck screenshots for steps {flagged or 'none'}")


if __name__ == "__main__":
    main()
