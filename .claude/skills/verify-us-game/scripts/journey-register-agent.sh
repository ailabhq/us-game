#!/usr/bin/env bash
# journey-register-agent.sh <lane> "<Agent name>"
#
# The owner's path in the lane's recorded browser, which must already be signed in as a human Player (run
# journey-save10.sh first in the same browser): account menu → My Agents → name, tick the attestation,
# Create Agent → the token panel shows the token once → Copy token → "I have saved it" → the Agent's row is active.
# Then checks the token from outside the browser (GET /api/session as the Agent) and the rows in D1.
# Writes the token to RUN_DIR/agent-token.txt (a throwaway local token) for journey-agent-put10.sh.
set -euo pipefail
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
load_lane "${1:-}"
pick_py
agent=${2:?usage: journey-register-agent.sh <lane> "<Agent name>"}
[ -f "$LANE_DIR/hb.env" ] || die "no browser in lane $LANE; run browser.sh $LANE start <run-name> and journey-save10.sh first"
# shellcheck disable=SC1091
. "$LANE_DIR/hb.env"
log=$RUN_DIR/journey.log

step() { echo "== $*" | tee -a "$log"; hb say "$*" >/dev/null; }
note() { echo "   $*" | tee -a "$log"; }
fail() { echo "FAIL: $*" | tee -a "$log"; hb shot fail >/dev/null 2>&1 || true; exit 1; }
act() { local o; o=$(hb "$@" 2>&1) || fail "hb $* -> $o"; echo "   hb $* -> $o" >>"$log"; }
expect() { [ "$1" = "$2" ] || fail "$3: expected '$2', got '$1'"; note "ok: $3 = '$1'"; }

owner_line=$(hb read '[data-pr=account]')
[[ "$owner_line" == "Signed in as "* ]] || fail "the browser is not signed in as a Player (account line '$owner_line')"
owner=${owner_line#Signed in as }

step "Owner $owner: open the account menu, then My Agents"
act click-on '[data-pr=account-open]'
act click-on '[data-pr=menu-agents]'
act wait-for '[data-pr=agents]'
step "Name the Agent \"$agent\", tick the attestation, Create Agent"
act fill-in '[data-pr=agent-name]' "$agent"
act click-on '[data-pr=agent-attest]'
act click-on '[data-pr=agent-create]'
act wait-for '[data-pr=token-panel]' 20
token=$(hb read '[data-pr=token]')
[[ "$token" =~ ^[A-Za-z0-9_-]{43}$ ]] || fail "the token panel shows '$token', not a 43-character token"
note "ok: token shown once (${token:0:6}…)"
step "Copy token, then I have saved it"
act click-on '[data-pr=token-copy]'
expect "$(hb read '[data-pr=token-copy]')" "Copied" "copy button"
act click-on '[data-pr=token-done]'
expect "$(hb count '[data-pr=token-panel]')" 0 "token panel after 'I have saved it'"
expect "$(hb count '[data-pr=agent][data-state=active]')" 1 "active Agent rows"
note "agent row: $(hb read '[data-pr=agent][data-state=active]')"
act shot agent-registered

step "Check the token as the Agent: GET /api/session"
session=$(curl -s -H "Authorization: Bearer $token" -H "X-Dev-Now: $(devnow)" "$BASE/api/session")
note "GET /api/session -> $session"
expect "$(printf '%s' "$session" | "$PY" -c 'import json,sys; p=json.load(sys.stdin)["player"]; print(p["kind"], p["display_name"])')" "agent $agent" "token's Player"
umask 077
printf '%s\n' "$token" >"$RUN_DIR/agent-token.txt"

q=${agent//\'/\'\'}
"$SCRIPTS/d1.sh" "$LANE" "SELECT a.id, a.kind, a.display_name, o.display_name AS owner, a.created_at, t.created_at AS token_created, t.revoked_at
  FROM players a JOIN players o ON o.id = a.owner_id JOIN agent_tokens t ON t.player_id = a.id
  WHERE a.display_name = '$q'" | tee "$RUN_DIR/d1-agent.txt" | tee -a "$log"
live=$("$SCRIPTS/d1.sh" "$LANE" "SELECT count(*) FROM players a JOIN players o ON o.id = a.owner_id JOIN agent_tokens t ON t.player_id = a.id
  WHERE a.display_name = '$q' AND a.kind = 'agent' AND o.kind = 'human' AND t.revoked_at IS NULL AND a.retired_at IS NULL" -list)
expect "$live" 1 "D1 active Agent with one live token, owned by a human"
step "Agent $agent registered under $owner; token verified"
echo "PASS journey-register-agent lane=$LANE agent=\"$agent\" owner=\"$owner\" token_file=$RUN_DIR/agent-token.txt" | tee -a "$log"
