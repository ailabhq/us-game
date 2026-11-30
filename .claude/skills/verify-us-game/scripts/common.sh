# shellcheck shell=bash disable=SC2034
# Sourced by the verify-us-game scripts. Not executable on its own.

SCRIPTS=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
VUG_ROOT=${VUG_ROOT:-/tmp/verify-us-game}                                    # scratch: removed by down.sh
VUG_EVIDENCE_ROOT=${VUG_EVIDENCE_ROOT:-$HOME/.local/share/verify-us-game}    # evidence: never removed by these scripts
PIN=2026-11-27T21:00:00Z   # the clocks start here: `turn open --offline` on the committed fixtures opens 2026-W49
export WRANGLER_SEND_METRICS=false

die() { echo "error: $*" >&2; exit 1; }

need_lane() {
	[[ "${1:-}" =~ ^[a-z0-9][a-z0-9-]{0,30}$ ]] || die "first argument must be a lane name matching [a-z0-9-], such as v1"
	LANE=$1
	LANE_DIR=$VUG_ROOT/$LANE
	SOCK=vug-$LANE
}

load_lane() {
	need_lane "$1"
	[ -f "$LANE_DIR/lane.env" ] || die "lane $LANE is not up ($LANE_DIR/lane.env missing); run up.sh $LANE"
	# shellcheck disable=SC1091
	. "$LANE_DIR/lane.env"
}

# A python3 that has Playwright (hbserver needs it; the game pipeline needs only 3.11+).
pick_py() {
	local p
	for p in "${VUG_PY:-}" /opt/miniconda3/bin/python3 python3; do
		[ -n "$p" ] && command -v "$p" >/dev/null 2>&1 && "$p" -c 'import playwright' 2>/dev/null && { PY=$(command -v "$p"); return; }
	done
	die "no python3 with Playwright; set VUG_PY or run: python3 -m pip install playwright && python3 -m playwright install chromium"
}

port_free() { ! lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

# The pinned clock now: PIN plus the real seconds since the lane booted.
devnow() { "${PY:-python3}" "$SCRIPTS/devnow.py" "$PIN" "$T0"; }

# A fresh evidence folder for one run: $VUG_EVIDENCE_ROOT/<UTC stamp>-<lane>-<run>. Sets RUN_DIR.
new_run_dir() {
	[[ "${1:-}" =~ ^[a-zA-Z0-9._-]+$ ]] || die "run name must match [a-zA-Z0-9._-]"
	RUN_DIR=$VUG_EVIDENCE_ROOT/$(date -u +%Y%m%dT%H%M%SZ)-$LANE-$1
	mkdir -p "$RUN_DIR"
	cp "$LANE_DIR/lane.env" "$RUN_DIR/lane.env"
}
