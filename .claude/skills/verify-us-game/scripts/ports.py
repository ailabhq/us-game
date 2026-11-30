#!/usr/bin/env python3
"""ports.py <lane-dir> NAME=LO-HI|NAME=N ...: picks a lane's ports and writes them to <lane-dir>/ports as NAME=port.

NAME=LO-HI takes the first port in LO..HI that nothing listens on (lsof) and that no other lane's ports file under
the same parent folder names. NAME=N checks N the same way and refuses when it is taken. An exclusive lock on
<parent>/.ports.lock covers the check and the write, so up.sh calls started at the same moment never pick the same
port; the kernel drops the lock if this process dies. A claim lasts until down.sh deletes the lane folder."""
import fcntl
import glob
import os
import re
import subprocess
import sys

lane_dir, specs = os.path.abspath(sys.argv[1]), sys.argv[2:]
root = os.path.dirname(lane_dir)
with open(os.path.join(root, ".ports.lock"), "w") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    lsof = subprocess.run(["lsof", "-nP", "-iTCP", "-sTCP:LISTEN"], capture_output=True, text=True).stdout.splitlines()
    listening = {int(p): line for line in lsof for p in re.findall(r":(\d+) \(LISTEN\)", line)}
    claimed = {}
    for f in glob.glob(os.path.join(root, "*", "ports")):
        if os.path.dirname(f) != lane_dir:
            for line in open(f):
                value = line.strip().partition("=")[2]
                if value.isdigit():
                    claimed[int(value)] = os.path.basename(os.path.dirname(f))
    picked = {}
    taken = lambda p: p in listening or p in claimed or p in picked.values()
    for spec in specs:
        name, _, ports = spec.partition("=")
        lo, _, hi = ports.partition("-")
        if hi:
            free = [p for p in range(int(lo), int(hi) + 1) if not taken(p)]
            if not free:
                sys.exit(f"error: no free port in {lo}-{hi} for {name}")
            picked[name] = free[0]
        else:
            p = int(lo)
            if p in listening:
                sys.exit(f"error: port {p} ({name}) is taken: {listening[p]}")
            if p in claimed:
                sys.exit(f"error: port {p} ({name}) is claimed by lane {claimed[p]}, still booting or not torn down")
            if p in picked.values():
                sys.exit(f"error: port {p} is given twice")
            picked[name] = p
    with open(os.path.join(lane_dir, "ports"), "w") as out:
        out.write("".join(f"{k}={v}\n" for k, v in picked.items()))
