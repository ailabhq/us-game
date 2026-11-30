#!/usr/bin/env bash
# journey-save10.sh <lane> ["Display Name"]
#
# The human path, end to end, as a first-time visitor in the lane's recorded browser (browser.sh start first):
# land on the map, draft all 10 Questions in the Turn sheet (Question 1 by a click in the chart's next-period slot,
# the rest by typing Low/Median/High), open Review, "Sign in with GitHub to save" through /auth/github and the
# stub consent page into the Worker's signIn(), choose the name, press "Save 10 Forecasts", wait for 10 saved rows,
# then prove it from D1 with proof-saved.sh. Every step is captioned in the video and logged to RUN_DIR/journey.log.
# Exits non-zero at the first step whose observed state differs from the expected one, with shots/fail.png.
set -euo pipefail
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
load_lane "${1:-}"
pick_py
[ -f "$LANE_DIR/hb.env" ] || die "no browser in lane $LANE; run browser.sh $LANE start <run-name> first"
# shellcheck disable=SC1091
. "$LANE_DIR/hb.env"
name=${2:-"Verifier $(date +%H%M%S)"}
log=$RUN_DIR/journey.log

step() { echo "== $*" | tee -a "$log"; hb say "$*" >/dev/null; }
note() { echo "   $*" | tee -a "$log"; }
fail() { echo "FAIL: $*" | tee -a "$log"; hb shot fail >/dev/null 2>&1 || true; exit 1; }
act() { local o; o=$(hb "$@" 2>&1) || fail "hb $* -> $o"; echo "   hb $* -> $o" >>"$log"; }
expect() { [ "$1" = "$2" ] || fail "$3: expected '$2', got '$1'"; note "ok: $3 = '$1'"; }
num() { "$PY" -c 'import sys; v = max(0.0, float(sys.argv[1])); print(format(round(v, 6), "f").rstrip("0").rstrip("."))' "$1"; }
calc() { "$PY" -c "import sys; a = [float(x) for x in sys.argv[1:]]; print($1)" "${@:2}"; }

step "First visit: open $BASE/ as a new visitor"
act goto /
act wait-for '#pr-chip' 30
chip=$(hb read '#pr-chip' aria-label)
[[ "$chip" == "Turn $TURN · locks in "* ]] || fail "Turn chip reads '$chip', expected an open $TURN"
note "ok: chip '$chip'"
expect "$(hb read '[data-pr=account]')" "Not signed in · Sign in with GitHub to save" "account line before sign-in"

for i in $(seq 0 9); do
	question=$(hb read '[data-pr=question]')
	expect "$(hb read '[data-pr=dot][aria-current]' data-i)" "$i" "shown Question index"
	naive=$(hb read '[data-pr=naive]' data-value)
	slo=$(hb read '[data-pr=spread]' data-low)
	shi=$(hb read '[data-pr=spread]' data-high)
	half=$(calc '(a[1] - a[0]) / 2' "$slo" "$shi")
	if [ "$i" = 0 ]; then
		step "Q$((i + 1)): $question — click the chart's next-period slot to set the median"
		act click-on '[data-pr=slot]'
		median=$(hb read '[data-pr=median-handle]' data-value)
		[ -n "$median" ] || fail "a click in the slot set no median"
	else
		median=$(num "$naive")
		step "Q$((i + 1)): $question — type median $median (Naive)"
		act fill-in '[data-pr=field-median]' "$median"
	fi
	low=$(num "$(calc 'a[0] - a[1]' "$median" "$half")")
	high=$(num "$(calc 'a[0] + a[1]' "$median" "$half")")
	step "Q$((i + 1)): 80% range $low to $high"
	act fill-in '[data-pr=field-low]' "$low"
	act fill-in '[data-pr=field-high]' "$high"
	expect "$(hb read "[data-pr=dot][data-i=\"$i\"]" data-state)" draft "Q$((i + 1)) dot"
	note "draft: low=$(hb read '[data-pr=field-low]' value) median=$(hb read '[data-pr=field-median]' value) high=$(hb read '[data-pr=field-high]' value)"
	act click-on '[data-pr=next]'
done

step "Review: 10 Drafts, none saved yet"
act wait-for '[data-pr=review]'
expect "$(hb count '[data-pr=row][data-state=draft]')" 10 "Review rows in state draft"
href=$(hb read '[data-pr=signin]' href)
[[ "$href" == /auth/github* ]] || fail "the sign-in link goes to '$href', not /auth/github"
note "ok: sign-in link $href"

step "Sign in with GitHub to save"
act click-on '[data-pr=signin]'
act wait-for '#ok' 30
[[ "$(hb url)" == https://github.com/login/oauth/authorize* ]] || fail "sign-in did not reach the GitHub consent page: $(hb url)"
note "ok: on $(hb url | cut -c1-80)…"
step "GitHub consent page (local stub): Authorize"
act click-on '#ok'

step "First sign-in: choose the name \"$name\""
act wait-for '[data-pr=signup]' 30
note "prefilled name: '$(hb read '[data-pr=signup-name]' value)'"
act fill-in '[data-pr=signup-name]' "$name"
act click-on '[data-pr=signup-submit]'

step "Review as a Player: press Save"
act wait-for '[data-pr=save]' 30
expect "$(hb read '[data-pr=save]')" "Save 10 Forecasts" "save button"
act click-on '[data-pr=save]'
saved=0
for _ in $(seq 30); do
	saved=$(hb count '[data-pr=row][data-state=saved]')
	[ "$saved" = 10 ] && break
	sleep 1
done
expect "$saved" 10 "Review rows in state saved"
expect "$(hb count '[data-pr=save-error]:visible')" 0 "visible save errors"
expect "$(hb read '[data-pr=account]')" "Signed in as $name" "account line after save"
chip=$(hb read '#pr-chip' aria-label)
[[ "$chip" == *"· 10 saved"* ]] || fail "Turn chip reads '$chip', expected '· 10 saved'"
note "ok: chip '$chip'"
note "first saved row: $(hb read '[data-pr=row][data-i="0"]')"
step "Saved: 10 of 10. Now check D1"
act shot review-saved

"$SCRIPTS/proof-saved.sh" "$LANE" "$name" 10 --out "$RUN_DIR/d1-proof.txt" | tee -a "$log"
step "D1 confirms 10 live Forecasts for $name"
act shot "done"
echo "PASS journey-save10 lane=$LANE player=\"$name\" evidence=$RUN_DIR" | tee -a "$log"
