#!/usr/bin/env python3
"""run_tester.py <lane> --path human|agent|owner --id ID --model MODEL [--timeout-min 45]

One fresh LLM tester, sandboxed, against a running lane. It answers "can a newcomer do this without help?",
which the scripted journeys cannot. The tester gets human affordances only:

- human/owner: the limited `hb` (look, click by number or pixel, type, say; no selectors), and its screenshots.
  Task: prompts/human-task.md (10 saved Forecasts) or prompts/owner-task.md (get an Agent token).
- agent: bash with curl and python3, the site behind clockproxy.py, and `owner "<message>"`, a scripted owner
  (owner.py serve) that hands over a token when asked. Every owner message counts as outside help.

`sandbox-exec` denies the checkout, /tmp/verify-us-game and the evidence root, except the tester's own home,
its client bin folder and (human) its shots. Run folder: $VUG_EVIDENCE_ROOT/<stamp>-<lane>-tester-<ID>/ with
meta.json, run.jsonl (omp events), and events.jsonl, shots/, video/ (human) or owner.jsonl (agent).
Afterwards: timeline.py RUNDIR, then trim_video.py RUNDIR (human) or agent_replay.py RUNDIR (agent),
and audit.py RUNDIR to void a run whose transcript touched the repo or the harness.
"""
import argparse
import datetime
import fcntl
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent
PY = sys.executable
FIRST = ["Alex", "Blake", "Chris", "Dana", "Eli", "Fran", "Gale", "Hollis", "Iris", "Jules", "Kerry", "Lane"]
LAST = ["Abara", "Bellamy", "Castro", "Dube", "Ellis", "Farah", "Gomez", "Hart", "Ibarra", "Jung", "Kovacs", "Lindqvist"]


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def lane_env(lane):
    env = {}
    for line in open(Path(os.environ.get("VUG_ROOT", "/tmp/verify-us-game")) / lane / "lane.env"):
        k, _, v = line.strip().partition("=")
        if k:
            env[k] = v
    return env


def persona(rid, path):
    h = zlib.crc32(rid.encode())
    gid = (630000 if path != "agent" else 650000) + h % 300000
    name = f"{FIRST[h % 12]} {LAST[(h >> 8) % 12]}"
    login = name.lower().replace(" ", "")[0] + name.lower().split()[-1]
    return {"github_id": gid, "login": login, "name": name}


def free(p):
    with socket.socket() as s:
        try:
            s.bind(("127.0.0.1", p))
            return True
        except OSError:
            return False


def pick(start, span, pair=False):
    for p in range(start, start + span):
        if free(p) and (not pair or free(p + 1000)):
            return p
    raise RuntimeError(f"no free port in {start}-{start + span}")


def wait_ready(proc, log, text, secs):
    deadline = time.time() + secs
    while text not in log.read_text():
        if proc.poll() is not None:
            raise RuntimeError(f"{log.name}: process exited early")
        if time.time() > deadline:
            raise RuntimeError(f"{log.name}: not ready in {secs}s")
        time.sleep(0.2)


def sandbox_profile(denied, allowed_rw, allowed_ro):
    def both(p):
        p = str(p)
        if p.startswith("/private/tmp/"):
            return [p, p[len("/private"):]]
        if p.startswith("/tmp/"):
            return [p, "/private" + p]
        return [p]

    def sub(paths):
        return " ".join(f'(subpath "{q}")' for p in paths for q in both(p))

    return "\n".join([
        "(version 1)",
        "(allow default)",
        f"(deny file-read* file-write* {sub(denied)})",
        f"(allow file-read* file-write* {sub(allowed_rw)})",
        f"(allow file-read* {sub(allowed_ro)})",
    ])


def terminate(proc, grace=8):
    if proc is None or proc.poll() is not None:
        return
    for sig, wait in ((signal.SIGTERM, grace), (signal.SIGKILL, 10)):
        try:
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            return
        try:
            proc.wait(wait)
            return
        except subprocess.TimeoutExpired:
            pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("lane")
    ap.add_argument("--path", choices=["human", "owner", "agent"], required=True)
    ap.add_argument("--id", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--timeout-min", type=float, default=45)
    a = ap.parse_args()
    if sys.platform != "darwin":
        sys.exit("run_tester.py sandboxes testers with macOS sandbox-exec; it does not run elsewhere")
    omp = shutil.which("omp") or os.path.expanduser("~/.bun/bin/omp")
    env_l = lane_env(a.lane)
    base = env_l["BASE"]
    evidence_root = Path(env_l["VUG_EVIDENCE_ROOT"])
    run = evidence_root / f"{datetime.datetime.now(datetime.timezone.utc):%Y%m%dT%H%M%SZ}-{a.lane}-tester-{a.id}"
    run.mkdir(parents=True)
    home, clientdir = run / "home", run / "bin"
    home.mkdir()
    clientdir.mkdir()

    per = persona(a.id, a.path)
    meta = {"id": a.id, "lane": a.lane, "path": a.path, "model": a.model, "persona": per, "base": base,
            "started_at": now(), "ended_at": None, "exit_code": None, "timed_out": False}
    prompt_kind = "agent" if a.path == "agent" else "human"
    sysprompt = (HERE / "prompts" / f"{prompt_kind}-system.md").read_text().strip()
    task = (HERE / "prompts" / f"{a.path}-task.md").read_text().strip()

    env = {k: os.environ.get(k, "") for k in ("HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG")}
    env["TERM"] = "dumb"
    base_path = ":".join([os.path.dirname(omp), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])
    env["PATH"] = f"{clientdir}:{base_path}"
    servers, hb_port = [], None
    try:
        port_lock = open(evidence_root / ".port.lock", "w")  # parallel launches must not pick the same ports
        fcntl.flock(port_lock, fcntl.LOCK_EX)
        if a.path in ("human", "owner"):
            shutil.copy(HERE / "hb", clientdir / "hb")
            hb_port = pick(47400, 500, pair=True)
            cert = Path(env_l["LANE_DIR"])
            if not (cert / "gh.crt").exists():
                subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", cert / "gh.key",
                                "-out", cert / "gh.crt", "-subj", "/CN=github.com", "-days", "30"], check=True, capture_output=True)
            log = run / "hbserver.log"
            hb = subprocess.Popen(
                [PY, SCRIPTS / "hbserver.py", "--port", str(hb_port), "--out", run, "--base", base,
                 "--label", f"{a.model} · {a.path} path", "--gh-id", str(per["github_id"]), "--gh-login", per["login"],
                 "--gh-name", per["name"], "--cert-dir", cert, "--pin", env_l["PIN"], "--t0", env_l["T0"]],
                stdout=open(log, "w"), stderr=subprocess.STDOUT, start_new_session=True)
            servers.append(hb)
            wait_ready(hb, log, "hbserver ready on", 90)
            env["HB_PORT"] = str(hb_port)
            tools, ro = "bash,read", [clientdir, run / "shots"]
            site = base
        else:
            shutil.copy(HERE / "owner", clientdir / "owner")
            pport = pick(46400, 500)
            log = run / "clockproxy.log"
            px = subprocess.Popen([PY, SCRIPTS / "clockproxy.py", a.lane, "--port", str(pport)],
                                  stdout=open(log, "w"), stderr=subprocess.STDOUT, start_new_session=True)
            servers.append(px)
            wait_ready(px, log, "clockproxy ready on", 30)
            oport = pick(49000, 500)
            log = run / "ownerserver.log"
            ow = subprocess.Popen([PY, SCRIPTS / "owner.py", "serve", a.lane, "--port", str(oport), "--run", run,
                                   "--owner-id", str(per["github_id"]), "--owner-name", per["name"], "--agent", f"{a.id}-bot"],
                                  stdout=open(log, "w"), stderr=subprocess.STDOUT, start_new_session=True)
            servers.append(ow)
            wait_ready(ow, log, "ownerserver ready on", 30)
            env["OWNER_PORT"] = str(oport)
            tools, ro = "bash", [clientdir]
            site = f"http://127.0.0.1:{pport}"
        port_lock.close()
        meta["site"] = site
        task = task.replace("{base}", site).replace("{gh_login}", per["login"]).replace("{turn}", env_l["TURN"]).replace("{lock_at}", env_l["LOCK_AT"])
        sysprompt = sysprompt.replace("{base}", site)
        (run / "meta.json").write_text(json.dumps(meta, indent=2))

        denied = [env_l["REPO"], Path(env_l["LANE_DIR"]).parent, evidence_root, SCRIPTS.parent]
        profile = sandbox_profile(denied, [home], ro)
        (run / "sandbox.sb").write_text(profile + "\n")
        cmd = ["/usr/bin/sandbox-exec", "-p", profile, omp, "-p", "--mode", "json", "--no-session", "--no-context-files",
               "--no-skills", "--no-rules", "--no-extensions", f"--tools={tools}", "--model", a.model,
               "--system-prompt", sysprompt, task]
        with open(run / "run.jsonl", "w") as out, open(run / "omp.stderr", "w") as err:
            p = subprocess.Popen(cmd, cwd=home, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=err, start_new_session=True)
            try:
                meta["exit_code"] = p.wait(a.timeout_min * 60)
            except subprocess.TimeoutExpired:
                meta["timed_out"] = True
                terminate(p)
                meta["exit_code"] = p.returncode
            except KeyboardInterrupt:
                terminate(p)
                meta["exit_code"] = p.returncode
                raise
    finally:
        if hb_port is not None:
            try:
                req = urllib.request.Request(f"http://127.0.0.1:{hb_port}/", data=b'{"cmd":"shutdown"}',
                                             headers={"Content-Type": "application/json"})
                urllib.request.urlopen(req, timeout=60).read()
            except Exception as e:
                print(f"shutdown POST failed: {e}", file=sys.stderr)
        for s in servers:
            try:
                s.wait(60 if s is servers[0] and hb_port else 0.1)
            except subprocess.TimeoutExpired:
                pass
            terminate(s, 2)
        meta["ended_at"] = now()
        (run / "meta.json").write_text(json.dumps(meta, indent=2))
    print(json.dumps({**meta, "run_dir": str(run)}))
    sys.exit(0 if meta["exit_code"] == 0 and not meta["timed_out"] else 1)


main()
