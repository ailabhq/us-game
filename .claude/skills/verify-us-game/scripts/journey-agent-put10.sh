#!/usr/bin/env bash
# journey-agent-put10.sh <lane> <token | @token-file> [model]
#
# The Agent's path from web/agents.md, over plain HTTP with curl: check the token, read current.json and the open
# Turn's packet, PUT a Forecast with `model` on every Question, read them back with GET /api/forecasts?turn=,
# then prove it from D1. Every request and answer goes to RUN_DIR/transcript.txt
# ($VUG_EVIDENCE_ROOT/<stamp>-<lane>-agent-put10/). The one header agents.md does not list is X-Dev-Now, the
# lane's clock pin (SKILL.md, "Clock pin").
set -euo pipefail
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
load_lane "${1:-}"
pick_py
token=${2:?usage: journey-agent-put10.sh <lane> <token | @token-file> [model]}
[[ "$token" == @* ]] && token=$(cat "${token#@}")
model=${3:-"verify-us-game naive-band script"}
new_run_dir agent-put10
tx=$RUN_DIR/transcript.txt

fail() { echo "FAIL: $*" | tee -a "$tx"; exit 1; }
call() { # call METHOD PATH [BODY]: prints the body; logs request, status and body
	local m=$1 p=$2 b=${3:-} out code
	echo "\$ curl -X $m $BASE$p${b:+ -d '$b'}" >>"$tx"
	if [ -n "$b" ]; then
		out=$(curl -s -w '\n%{http_code}' -X "$m" -H "Authorization: Bearer $token" -H "X-Dev-Now: $(devnow)" -H 'Content-Type: application/json' -d "$b" "$BASE$p")
	else
		out=$(curl -s -w '\n%{http_code}' -X "$m" -H "Authorization: Bearer $token" -H "X-Dev-Now: $(devnow)" "$BASE$p")
	fi
	code=${out##*$'\n'}
	out=${out%$'\n'*}
	printf '%s %s\n\n' "$code" "$out" >>"$tx"
	printf '%s' "$out"
	[[ "$code" == 2* ]] || fail "$m $p answered $code $out"
}

session=$(call GET /api/session)
read -r kind agent < <(printf '%s' "$session" | "$PY" -c 'import json,sys; p=json.load(sys.stdin)["player"]; print(p["kind"], p["display_name"])')
[ "$kind" = agent ] || fail "the token belongs to a $kind, not an Agent"
echo "== token is Agent \"$agent\"" | tee -a "$tx"
turn=$(call GET /data/game/current.json | "$PY" -c 'import json,sys; print(json.load(sys.stdin)["open"])')
[ "$turn" = "$TURN" ] || fail "current.json opens $turn, the lane opened $TURN"
call GET "/data/game/turns/$turn/packet.json" >"$RUN_DIR/packet.json"
echo "== open Turn $turn, $(grep -o '"id":"[^"]*/[^"]*"' "$RUN_DIR/packet.json" | wc -l | tr -d ' ') Questions in the packet" | tee -a "$tx"

"$PY" -c '
import json, sys
model = sys.argv[2]
for q in json.load(open(sys.argv[1]))["questions"]:
    n, s = q["naive"]["value"], q["scale"]
    low = max(0.0, n - s) if n >= 0 else n - s
    print(q["id"], json.dumps({"low": round(low, 6), "median": n, "high": round(n + s, 6), "model": model}))
' "$RUN_DIR/packet.json" "$model" | while read -r qid body; do
	r=$(call PUT "/api/forecasts/$qid" "$body")
	echo "== PUT $qid -> version $(printf '%s' "$r" | "$PY" -c 'import json,sys; print(json.load(sys.stdin)["version"])')" | tee -a "$tx"
done

n=$(call GET "/api/forecasts?turn=$turn" | "$PY" -c 'import json,sys; print(len(json.load(sys.stdin)["forecasts"]))')
echo "== GET /api/forecasts?turn=$turn lists $n Forecasts" | tee -a "$tx"
[ "$n" = "$QUESTIONS" ] || fail "the API lists $n Forecasts, expected $QUESTIONS"

"$SCRIPTS/proof-saved.sh" "$LANE" "$agent" "$QUESTIONS" --out "$RUN_DIR/d1-proof.txt"
echo "PASS journey-agent-put10 lane=$LANE agent=\"$agent\" evidence=$RUN_DIR" | tee -a "$tx"
