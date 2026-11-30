#!/usr/bin/env python3
"""trim_video.py RUNDIR -> RUNDIR/walkthrough.mp4 (human path, idle time compressed).

Kept intervals: [t-0.5, t+3.0] around every events.jsonl event ([t, t+3.5] for `say`),
clipped to the video, merged when the gap between them is < 0.4 s (a shorter gap is not worth a cut),
otherwise hard-cut (no crossfade).
If videos.json lists more than one file (popup tab) the extra files are appended in order,
untrimmed and sped up 4x.
"""
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from vuglib import FFMPEG, duration, read_json, read_jsonl, resolve_in_run

FPS = 25
MIN_GAP = 0.4


def intervals(events, vid_dur):
    raw = []
    for e in events:
        t = float(e["t"])
        a, b = (t, t + 3.5) if e["kind"] == "say" else (t - 0.5, t + 3.0)
        a, b = max(0.0, a), min(vid_dur, b)
        if b > a:
            raw.append((a, b))
    raw.sort()
    merged = []
    for a, b in raw:
        if merged and a - merged[-1][1] < MIN_GAP:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))
    return merged


def main():
    rundir = Path(sys.argv[1]).resolve()
    events = read_jsonl(rundir / "events.jsonl")
    vids = [resolve_in_run(rundir, v, "video") for v in read_json(rundir / "videos.json", [])]
    if not vids:
        vids = sorted((rundir / "video").glob("*.webm"))
    if not vids or not events:
        sys.exit(f"{rundir}: need videos.json/video/*.webm and events.jsonl")

    main_dur = duration(vids[0])
    segs = intervals(events, main_dur)
    if not segs:
        sys.exit("no kept intervals")
    # fps first: webm timestamps are variable, and select/setpts need a constant frame rate.
    expr = "+".join(f"between(t,{a:.3f},{b:.3f})" for a, b in segs)
    chains = [
        f"[0:v]fps={FPS},select='{expr}',setpts=N/({FPS}*TB),scale=1280:800,setsar=1,format=yuv420p[v0]"
    ]
    for i in range(1, len(vids)):
        chains.append(f"[{i}:v]fps={FPS},setpts=PTS/4,scale=1280:800,setsar=1,format=yuv420p[v{i}]")
    if len(vids) > 1:
        chains.append("".join(f"[v{i}]" for i in range(len(vids))) + f"concat=n={len(vids)}:v=1:a=0[out]")
    else:
        chains[0] = chains[0].replace("[v0]", "[out]")

    out = rundir / "walkthrough.mp4"
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as f:
        f.write(";\n".join(chains))
        script = f.name
    cmd = [FFMPEG, "-y", "-v", "error"]
    for v in vids:
        cmd += ["-i", str(v)]
    cmd += ["-/filter_complex", script, "-map", "[out]", "-r", str(FPS),
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", "-an", str(out)]
    try:
        subprocess.run(cmd, check=True)
    finally:
        Path(script).unlink(missing_ok=True)
    print(f"{out}: {duration(out):.2f}s (source {main_dur:.2f}s, {len(segs)} segments, {len(vids)} video file(s))")


if __name__ == "__main__":
    main()
