#!/usr/bin/env bash
# down.sh <lane>
#
# Tears down only what up.sh and browser.sh started for this lane: finalizes a running browser's video first
# (browser.sh stop), kills the lane's private tmux server (`tmux -L vug-<lane>`: the Worker and the browser),
# checks the lane's ports are free, then deletes /tmp/verify-us-game/<lane>/ (scratch site, D1, logs).
# Never kills by process name. Never touches $VUG_EVIDENCE_ROOT: the lane's evidence folders are listed at the end.
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
need_lane "${1:-}"
[ -d "$LANE_DIR" ] || { echo "lane $LANE: nothing to tear down ($LANE_DIR absent)"; exit 0; }

[ -f "$LANE_DIR/hb.env" ] && "$SCRIPTS/browser.sh" "$LANE" stop
tmux -L "$SOCK" kill-server 2>/dev/null || true

# The lane's ports: <lane>/ports from up.sh's pick (present even when the boot failed before lane.env), else lane.env.
ports=$LANE_DIR/ports
[ -f "$ports" ] || ports=$LANE_DIR/lane.env
if [ -f "$ports" ]; then
	# shellcheck disable=SC1090
	. "$ports"
	for _ in $(seq 40); do port_free "$PORT" && port_free "$INSPECTOR" && break; sleep 0.25; done
	for p in "$PORT" "$INSPECTOR" ${CALENDAR:-}; do
		pid=$(lsof -nP -t -iTCP:"$p" -sTCP:LISTEN 2>/dev/null | head -1)
		[ -z "$pid" ] && continue
		ppid=$(ps -o ppid= -p "$pid" | tr -d ' ')
		if ps -o command= -p "$pid" -p "$ppid" | grep -qF -- "$LANE_DIR"; then
			echo "port $p still held by this lane's pid $pid; stopping it"
			kill "$pid" 2>/dev/null
		else
			echo "warning: port $p is held by pid $pid, which this lane did not start; left alone" >&2
		fi
	done
fi

rm -rf "$LANE_DIR"
echo "lane $LANE: down; removed $LANE_DIR"
ls -d "$VUG_EVIDENCE_ROOT"/*-"$LANE"-* 2>/dev/null | sed 's/^/evidence kept: /'
exit 0
