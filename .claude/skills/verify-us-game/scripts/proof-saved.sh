#!/usr/bin/env bash
# proof-saved.sh <lane> "<display name>" [expected, default 10] [--out FILE]
#
# Reads the lane's D1 (on a copy) and lists the Player's live Forecasts in the open Turn: the last version of
# each Question, skipping a Question whose last version is a tombstone (withdrawn). Prints the Player row,
# one row per Question, and a verdict line. Exits 0 only when the count equals `expected`.
set -euo pipefail
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
load_lane "${1:-}"
name=${2:?usage: proof-saved.sh <lane> "<display name>" [expected] [--out FILE]}
shift 2
expected=10
out=
while [ $# -gt 0 ]; do
	case $1 in
		--out) out=$2; shift 2 ;;
		*) expected=$1; shift ;;
	esac
done
q=${name//\'/\'\'}

live="WITH p AS (SELECT * FROM players WHERE display_name = '$q' AND deleted_at IS NULL),
last AS (
  SELECT fv.* FROM forecast_versions fv JOIN p ON p.id = fv.player_id
  WHERE fv.version = (SELECT max(version) FROM forecast_versions x WHERE x.player_id = fv.player_id AND x.question_id = fv.question_id)
)
SELECT last.question_id, last.version, last.low, last.median, last.high, last.model, last.server_time, substr(last.receipt, 1, 12) AS receipt
FROM last JOIN questions q ON q.id = last.question_id
WHERE last.tombstone = 0 AND q.turn = '$TURN' ORDER BY last.question_id"

report=$(
	echo "lane $LANE · $BASE · checkout $REPO@$REPO_HEAD · Turn $TURN · read $(date -u +%Y-%m-%dT%H:%M:%SZ)"
	echo
	echo "players:"
	"$SCRIPTS/d1.sh" "$LANE" "SELECT id, kind, display_name, owner_id, created_at, retired_at FROM players WHERE display_name = '$q'"
	echo
	echo "live Forecasts (last version per Question, $TURN):"
	"$SCRIPTS/d1.sh" "$LANE" "$live"
)
n=$("$SCRIPTS/d1.sh" "$LANE" "SELECT count(*) FROM ($live)" -list)
if [ "$n" = "$expected" ]; then verdict="PASS: D1 holds $n live Forecasts for \"$name\" in $TURN (expected $expected)"; rc=0
else verdict="FAIL: D1 holds $n live Forecasts for \"$name\" in $TURN (expected $expected)"; rc=1; fi
report=$(printf '%s\n\n%s\n' "$report" "$verdict")
[ -n "$out" ] && printf '%s\n' "$report" >"$out"
printf '%s\n' "$report"
exit $rc
