#!/usr/bin/env bash
# browser.sh <lane> start <run-name> [--gh-id N] [--gh-login L] [--gh-name "Full Name"] [--gh-created ISO]
# browser.sh <lane> stop
#
# start: launches hbserver, a recorded headless Chromium, in the lane's tmux server. Its evidence folder is
#   $VUG_EVIDENCE_ROOT/<UTC stamp>-<lane>-<run-name>/ (events.jsonl, shots/, video/). Writes <lane>/hb.env,
#   which sets HB_PORT, RUN_DIR and puts `hb` on PATH: `source /tmp/verify-us-game/<lane>/hb.env`.
#   The --gh-* values are the GitHub account the stub consent page signs in as. Defaults: a fresh id per run,
#   login "verifier", name "Ada Lovelace", created 2016-03-01 (old enough to join).
# stop: closes the browser (finalizing the video), renders RUN_DIR/walkthrough.mp4 with idle time cut,
#   and removes hb.env. The evidence folder stays.
set -euo pipefail
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
load_lane "${1:-}"
action=${2:-}
pick_py

hb_alive() { [ -f "$LANE_DIR/hb.env" ] && tmux -L "$SOCK" has-session -t browser 2>/dev/null; }

stop_browser() {
	[ -f "$LANE_DIR/hb.env" ] || { echo "no browser running in lane $LANE"; return 0; }
	# shellcheck disable=SC1091
	. "$LANE_DIR/hb.env"
	if tmux -L "$SOCK" has-session -t browser 2>/dev/null; then
		curl -s -m 90 -X POST -H 'Content-Type: application/json' -d '{"cmd":"shutdown"}' "http://127.0.0.1:$HB_PORT/" >/dev/null || true
		for _ in $(seq 120); do tmux -L "$SOCK" has-session -t browser 2>/dev/null || break; sleep 0.5; done
		tmux -L "$SOCK" kill-session -t browser 2>/dev/null || true
	fi
	rm -f "$LANE_DIR/hb.env"
	if [ -s "$RUN_DIR/videos.json" ] || ls "$RUN_DIR"/video/*.webm >/dev/null 2>&1; then
		"$PY" "$SCRIPTS/trim_video.py" "$RUN_DIR" || echo "warning: walkthrough.mp4 not rendered; the raw video is in $RUN_DIR/video" >&2
	fi
	echo "evidence: $RUN_DIR"
}

case $action in
start)
	run=${3:?usage: browser.sh <lane> start <run-name> [--gh-id N] [--gh-login L] [--gh-name NAME] [--gh-created ISO]}
	shift 3
	gh_id=$((700000 + $(date +%s) % 200000))
	gh_login=verifier
	gh_name="Ada Lovelace"
	gh_created=2016-03-01T00:00:00Z
	while [ $# -gt 0 ]; do
		case $1 in
			--gh-id) gh_id=$2; shift 2 ;;
			--gh-login) gh_login=$2; shift 2 ;;
			--gh-name) gh_name=$2; shift 2 ;;
			--gh-created) gh_created=$2; shift 2 ;;
			*) die "unknown option $1" ;;
		esac
	done
	[[ "$gh_name$gh_login" != *"'"* ]] || die "--gh-name and --gh-login may not contain a single quote"
	hb_alive && die "lane $LANE already has a browser; run browser.sh $LANE stop first"
	new_run_dir "$run"
	if [ ! -f "$LANE_DIR/gh.crt" ]; then
		openssl req -x509 -newkey rsa:2048 -nodes -keyout "$LANE_DIR/gh.key" -out "$LANE_DIR/gh.crt" \
			-subj /CN=github.com -days 30 >/dev/null 2>&1 || die "openssl could not make the github.com stub certificate"
	fi
	# hb port and its GitHub stub (+1000), claimed in <lane>/ports under ports.py's lock so browsers of lanes
	# started at the same moment never pick the same pair.
	"$PY" "$SCRIPTS/ports.py" "$LANE_DIR" --add HB=47400-47899+1000 || die "no free port pair in 47400-47899 (+1000)"
	hb_port=$(sed -n 's/^HB=//p' "$LANE_DIR/ports")
	label="verify-us-game · $LANE · $run"
	tmux -L "$SOCK" new-session -d -s browser -c "$RUN_DIR" \
		"'$PY' '$SCRIPTS/hbserver.py' --port $hb_port --out '$RUN_DIR' --base '$BASE' --label '$label' --gh-id '$gh_id' --gh-login '$gh_login' --gh-name '$gh_name' --gh-created '$gh_created' --cert-dir '$LANE_DIR' --pin '$PIN' --t0 '$T0' >'$RUN_DIR/hbserver.log' 2>&1"
	for _ in $(seq 120); do
		grep -sq "hbserver ready on $hb_port" "$RUN_DIR/hbserver.log" && break
		tmux -L "$SOCK" has-session -t browser 2>/dev/null || break
		sleep 0.5
	done
	grep -sq "hbserver ready on $hb_port" "$RUN_DIR/hbserver.log" || { cat "$RUN_DIR/hbserver.log" >&2; die "hbserver did not start"; }
	cat >"$LANE_DIR/hb.env" <<EOF
export HB_PORT=$hb_port
export RUN_DIR='$RUN_DIR'
export GH_ID=$gh_id
export PATH='$SCRIPTS':\$PATH
EOF
	printf '{"gh_id": %s, "gh_login": "%s", "gh_name": "%s", "gh_created": "%s", "hb_port": %s}\n' \
		"$gh_id" "$gh_login" "$gh_name" "$gh_created" "$hb_port" >"$RUN_DIR/persona.json"
	echo "browser ready: lane=$LANE hb_port=$hb_port github_id=$gh_id evidence=$RUN_DIR"
	echo "env: source $LANE_DIR/hb.env"
	;;
stop) stop_browser ;;
*) die "usage: browser.sh <lane> start <run-name> | stop" ;;
esac
