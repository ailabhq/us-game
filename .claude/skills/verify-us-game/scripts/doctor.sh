#!/usr/bin/env bash
# doctor.sh <lane>
#
# Read-only: is this lane worth driving? Checks that the Worker on the lane's port is the one this lane started
# (its command line names the lane's folder), that it is the dev build with the sign-in stub and the clock pin,
# that the open Turn and its Questions are served and synced, that the pinned clock is before the Lock, and
# whether a browser is attached. On a post-Lock lane (lane.env sets WEEK) it also checks that the pinned clock is
# past that Turn's Lock and that its dump, scores.json, changes.json, league.json and a record are served, with
# a Print landed by the pinned clock. Prints one line per check and exits non-zero if any check fails.
set -uo pipefail
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
need_lane "${1:-}"
fails=0
ok() { echo "ok    $*"; }
bad() { echo "FAIL  $*"; fails=$((fails + 1)); }

[ -f "$LANE_DIR/lane.env" ] || { echo "FAIL  lane $LANE is not up: $LANE_DIR/lane.env missing (run up.sh $LANE)"; exit 1; }
# shellcheck disable=SC1091
. "$LANE_DIR/lane.env"
PY=$(command -v python3)

[[ "$BASE" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] && ok "origin $BASE is loopback" || bad "origin $BASE is not loopback"
tmux -L "$SOCK" has-session -t worker 2>/dev/null && ok "tmux -L $SOCK session worker alive" || bad "tmux -L $SOCK has no worker session (Worker exited? see $LANE_DIR/worker.log)"

pid=$(lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | head -1)
if [ -z "$pid" ]; then
	bad "nothing listens on $PORT"
else
	ppid=$(ps -o ppid= -p "$pid" | tr -d ' ')
	if ps -o command= -p "$pid" -p "$ppid" | grep -qF -- "--persist-to $LANE_DIR/state"; then
		ok "port $PORT is this lane's Worker (pid $pid)"
	else
		bad "port $PORT belongs to pid $pid, not this lane's Worker: $(ps -o command= -p "$pid" | cut -c1-120)"
	fi
fi

[ "$(curl -s -m 5 "$BASE/api/x")" = '{"error":"not_found"}' ] && ok "API answers (/api/x -> not_found)" || bad "$BASE/api/x does not answer {\"error\":\"not_found\"}"
code=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$BASE/auth/dev?github_id=1&created_at=bad")
[ "$code" = 422 ] && ok "dev sign-in is on (/auth/dev answers 422 bad_account to a bad query)" || bad "/auth/dev answers $code, expected 422: DEV_AUTH is off, so the GitHub stub cannot sign in"
[ "$(curl -s -m 5 -H 'X-Dev-Now: nonsense' "$BASE/api/session")" = '{"error":"bad_dev_now"}' ] && ok "clock pin is on (DEV_CLOCK=1)" || bad "X-Dev-Now is ignored: DEV_CLOCK is off"
open=$(curl -s -m 5 "$BASE/data/game/current.json" | "$PY" -c 'import json,sys; print(json.load(sys.stdin).get("open"))' 2>/dev/null)
[ "$open" = "$TURN" ] && ok "current.json opens $TURN" || bad "current.json opens '$open', expected $TURN"
nq=$(curl -s -m 5 "$BASE/data/game/turns/$TURN/packet.json" | "$PY" -c 'import json,sys; print(len(json.load(sys.stdin)["questions"]))' 2>/dev/null)
[ "$nq" = "$QUESTIONS" ] && ok "packet serves $nq Questions" || bad "packet serves '$nq' Questions, expected $QUESTIONS"
synced=$("$SCRIPTS/d1.sh" "$LANE" "SELECT count(*) FROM questions WHERE turn = '$TURN'" -list 2>/dev/null)
[ "$synced" = "$QUESTIONS" ] && ok "D1 holds $synced synced Questions for $TURN" || bad "D1 holds '$synced' Questions for $TURN, expected $QUESTIONS (questions sync)"

now=$(devnow)
[[ "$now" < "$LOCK_AT" ]] && ok "pinned clock $now is before the Lock $LOCK_AT" || bad "pinned clock $now is at or past the Lock $LOCK_AT: the lane has run ~2 days; down.sh and up.sh again"

if [ -n "${WEEK:-}" ]; then
	[[ "$now" > "$WEEK_LOCK_AT" ]] && ok "pinned clock $now is past the Lock of $WEEK, $WEEK_LOCK_AT" || bad "pinned clock $now is not past the Lock of $WEEK, $WEEK_LOCK_AT"
	prev=$(curl -s -m 5 "$BASE/data/game/current.json" | "$PY" -c 'import json,sys; print(json.load(sys.stdin).get("previous"))' 2>/dev/null)
	[ "$prev" = "$WEEK" ] && ok "current.json names $WEEK previous, so the page shows its Release week" || bad "current.json names '$prev' previous, expected $WEEK"
	lock=${WEEK_LOCK_AT:0:4}${WEEK_LOCK_AT:5:2}${WEEK_LOCK_AT:8:2}T${WEEK_LOCK_AT:11:2}${WEEK_LOCK_AT:14:2}Z
	for f in "turns/$WEEK/dump-$lock.json" "turns/$WEEK/scores.json" "turns/$WEEK/changes.json" league.json; do
		code=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$BASE/data/game/$f")
		[ "$code" = 200 ] && ok "serves data/game/$f" || bad "data/game/$f answers $code (up.sh --after-lock writes it)"
	done
	week=$("$PY" - "$BASE/data/game" "$WEEK" "$now" <<'PY' 2>&1
import json, sys, urllib.request
base, week, now = sys.argv[1:]
get = lambda p: json.load(urllib.request.urlopen(f"{base}/{p}", timeout=5))
at = {q["id"]: q["release"]["at"] for q in get(f"turns/{week}/packet.json")["questions"]}
scores = get(f"turns/{week}/scores.json")
landed = sum(q["status"] == "settled" and at[q["id"]] <= now for q in scores["questions"])
league = get("league.json")["players"]
record = urllib.request.urlopen(f"{base}/records/{league[0]['id']}.json", timeout=5).status if league else 0
print(landed, len(scores["questions"]), len(scores["players"]), len(league), record)
PY
)
	read -r landed nq nscored nleague record <<<"$week"
	[ "${landed:-0}" -gt 0 ] 2>/dev/null && ok "$WEEK: $landed of $nq Prints landed by the pinned clock, $nscored Players scored" || bad "$WEEK has no Print landed by $now: $week"
	[ "${nleague:-0}" -gt 0 ] 2>/dev/null && [ "$record" = 200 ] && ok "league.json lists $nleague Players, and the first one's record is served" || bad "league.json or records/ missing: $week"
fi

head=$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null)
dirty=$(git -C "$REPO" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
echo "info  checkout $REPO at $head ($dirty uncommitted paths; booted at $REPO_HEAD); the Worker reloads on file changes"

if [ -f "$LANE_DIR/hb.env" ]; then
	# shellcheck disable=SC1091
	. "$LANE_DIR/hb.env"
	u=$(curl -s -m 10 -X POST -H 'Content-Type: application/json' -d '{"cmd":"url"}' "http://127.0.0.1:$HB_PORT/")
	[ -n "$u" ] && ok "browser on hb port $HB_PORT, at $u, evidence $RUN_DIR" || bad "hb.env names port $HB_PORT but no browser answers (browser.sh $LANE stop, then start)"
else
	echo "info  no browser attached (browser.sh $LANE start <run-name>)"
fi

[ "$fails" = 0 ] && echo "lane $LANE: healthy" || echo "lane $LANE: $fails check(s) failed"
exit $((fails > 0))
