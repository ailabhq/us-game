#!/usr/bin/env bash
# journey-week.sh <lane>
#
# The post-Lock surfaces, in the lane's recorded browser, on a lane booted with `up.sh <lane> --after-lock` and a
# browser started as Ada (`browser.sh <lane> start <run> --gh-id 7101 --gh-name "Ada Lovelace"`). Signed out: a
# locked Turn's Question link /t/<turn>/<question> lands on the spectator's Release week with that card open, and
# Ada's result link /r/<ada>/<turn> lands on her week. Then the real sign-in through the stub consent page, and as
# Ada: the chip's week state, her Release week (results, cards, Everyone's Forecasts), the League and its filters,
# Share this Turn, a Question's Share and a League row's Share (copy link, clipboard, Download image, the card's
# text), a copied link followed, /t/<turn> as a Player, the Worker's link previews (curl with the pinned X-Dev-Now)
# and My record. Reads the lane's scores.json, league.json and records back into RUN_DIR/week-files/ and the
# Players' saved Forecasts from D1 into RUN_DIR/d1-week.txt. Every step is captioned and logged to
# RUN_DIR/journey.log; exits non-zero at the first unexpected state, with shots/fail.png.
set -euo pipefail
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
load_lane "${1:-}"
pick_py
[ -n "${WEEK:-}" ] || die "lane $LANE has no locked Turn; boot it with up.sh $LANE --after-lock"
[ -f "$LANE_DIR/hb.env" ] || die "no browser in lane $LANE; run browser.sh $LANE start <run-name> --gh-id 7101 --gh-name \"Ada Lovelace\" first"
# shellcheck disable=SC1091
. "$LANE_DIR/hb.env"
[ "$GH_ID" = 7101 ] || die "the browser signs in as GitHub id $GH_ID; start it with --gh-id 7101, Ada's account (seed_week.py)"
log=$RUN_DIR/journey.log
G=$LANE_DIR/game

step() { echo "== $*" | tee -a "$log"; hb say "$*" >/dev/null; }
note() { echo "   $*" | tee -a "$log"; }
fail() { echo "FAIL: $*" | tee -a "$log"; hb shot fail >/dev/null 2>&1 || true; exit 1; }
act() { local o; o=$(hb "$@" 2>&1) || fail "hb $* -> $o"; echo "   hb $* -> $o" >>"$log"; }
expect() { [ "$1" = "$2" ] || fail "$3: expected '$2', got '$1'"; note "ok: $3 = '$1'"; }
has() { [[ "$1" == *"$2"* ]] || fail "$3: '$1' does not contain '$2'"; note "ok: $3 contains '$2'"; }
q() { "$PY" -c "import json, sys; d = json.load(open(sys.argv[1])); print($2)" "$1"; }
id_of() { q "$G/league.json" "next(p['id'] for p in d['players'] if p['name'] == '$1')"; }

ADA=$(id_of Ada)
BOT=$(id_of "Ada Bot")
read -r SETTLED PENDING < <(q "$G/turns/$WEEK/scores.json" "'%d %d' % (sum(x['status'] == 'settled' for x in d['questions']), sum(x['status'] == 'pending' for x in d['questions']))")
LANDED_Q=$(q "$G/turns/$WEEK/scores.json" "next(x['id'] for x in d['questions'] if x['status'] == 'settled')")
PENDING_Q=$(q "$G/turns/$WEEK/scores.json" "next(x['id'] for x in d['questions'] if x['status'] == 'pending')")
NQ=$((SETTLED + PENDING))
note "Ada $ADA, Ada Bot $BOT; $WEEK: $SETTLED settled, $PENDING pending; landed $LANDED_Q, pending $PENDING_Q"

step "Visitor opens a locked Turn's Question link /t/$WEEK/$LANDED_Q"
act goto "/t/$WEEK/$LANDED_Q"
act wait-for '[data-pr=week]' 30
expect "$(hb read '[data-pr=week]' data-spectator)" true "spectator week"
expect "$(hb read '[data-pr=week-summary]' data-mode)" spectator "summary mode"
expect "$(hb read '[data-pr=card][aria-current]' data-id)" "$LANDED_Q" "the card the link names is current"
n=$(hb count "[data-pr=card][aria-current] [data-pr=everyone-row]")
[ "$n" -gt 0 ] || fail "the linked card does not show Everyone's Forecasts"
note "ok: the linked card shows $n rows of Everyone's Forecasts"
has "$(hb url)" "/t/$WEEK/$LANDED_Q" "address"
expect "$(hb read '#pr-chip' data-state)" open "visitor's chip state"
expect "$(hb read '[data-pr=view-week]' aria-pressed)" true "Last Turn · Release week pressed"
act shot t-question-visitor

step "The switch: Turn $TURN, then back to Last Turn · Release week"
act click-on '[data-pr=view-turn]'
act wait-for '[data-pr=question]'
expect "$(hb read '[data-pr=view-turn]' aria-pressed)" true "Turn $TURN pressed"
act click-on '[data-pr=view-week]'
act wait-for '[data-pr=week]'

step "Visitor opens Ada's result link /r/<Ada>/$WEEK"
act goto "/r/$ADA/$WEEK"
act wait-for '[data-pr=week-who]' 30
has "$(hb read '[data-pr=week-who]')" "Ada's results" "week-who"
has "$(hb read '[data-pr=week-points]')" "pts" "Ada's Points on her week"
act shot r-player-visitor

step "Sign in with GitHub as Ada"
act goto /
act wait-for '#pr-chip' 30
[ "$(hb count '[data-pr=sheet]')" = 0 ] && act click-on '#pr-chip'
act click-on '[data-pr=account-signin]'
act wait-for '#ok' 30
act click-on '#ok'
act wait-for '#pr-chip' 30
for _ in $(seq 20); do [ "$(hb read '#pr-chip' data-state)" = week ] && break; sleep 0.5; done
expect "$(hb read '#pr-chip' data-state)" week "Ada's chip state"
chip=$(hb read '#pr-chip' aria-label)
has "$chip" "Release week · " "chip"
expect "$(hb read '[data-pr=player-title]')" "Title · $(q "$G/league.json" "next(p['title'] for p in d['players'] if p['id'] == '$ADA')")" "player title"

step "The chip opens Ada's Release week"
[ "$(hb count '[data-pr=sheet]')" = 0 ] || act click-on '#pr-chip'
act click-on '#pr-chip'
act wait-for '[data-pr=week]' 30
has "$(hb url)" "turn=week" "hash"
expect "$(hb read '[data-pr=week]' data-spectator)" false "spectator"
expect "$(hb read '[data-pr=week-summary]' data-mode)" mine "summary mode"
has "$chip" "$(hb read '[data-pr=week-points]')" "chip Points equal the summary's"
has "$(hb read '[data-pr=week-counts]')" "$SETTLED of $NQ settled" "counts"
expect "$(hb count '[data-pr=card][data-state=landed]')" "$SETTLED" "landed cards"
expect "$(hb count '[data-pr=card][data-state=pending]')" "$PENDING" "pending cards"
expect "$(hb count '[data-pr=spark-print]')" "$SETTLED" "sparklines with the Print"
expect "$(hb count '[data-pr=spark-range]')" "$NQ" "sparklines with Ada's range"
first=$(hb read "[data-pr=card][data-id=\"$LANDED_Q\"] [data-pr=week-result]")
has "$first" "pts · Print" "landed result line"
note "result: $first"
has "$(hb read "[data-pr=card][data-id=\"$PENDING_Q\"] [data-pr=week-result]")" "the Print is due" "pending result line"
has "$(hb read '[data-pr=remind-line]')" "Add to your calendar" "reminder line"
has "$(hb read '[data-pr=play-next]')" "Play Turn $TURN" "play-next"
act shot week-mine

step "Everyone's Forecasts on $LANDED_Q"
act click-on "[data-pr=card][data-id=\"$LANDED_Q\"] [data-pr=everyone-toggle]"
kinds=$(hb read "[data-pr=card][data-id=\"$LANDED_Q\"] [data-pr=everyone-row]" data-kind | sort | uniq -c | tr -s ' ' | tr '\n' ';')
note "rows by kind: $kinds"
has "$kinds" "2 baseline" "Baselines"
has "$kinds" "agent" "an Agent row"
has "$(hb read "[data-pr=card][data-id=\"$LANDED_Q\"] [data-pr=rationale]")" "Naive, one scale either side." "Ada Bot's rationale from the dump"

step "The League and its filters"
expect "$(hb count '[data-pr=league-row]')" "$(q "$G/league.json" "len(d['players'])")" "League rows"
expect "$(hb count '[data-pr=baseline]')" 2 "Baselines under All"
act click-on '[data-pr=league-filter][data-filter=agent]'
expect "$(hb read '[data-pr=league-row]' data-kind | sort -u)" agent "kinds under Agents"
expect "$(hb count '[data-pr=baseline]')" 0 "Baselines under Agents"
act click-on '[data-pr=league-filter][data-filter=human]'
expect "$(hb read '[data-pr=league-row]' data-kind | sort -u)" human "kinds under Humans"
act click-on '[data-pr=league-filter][data-filter=all]'
has "$(hb read "[data-pr=league-row][data-id=\"$BOT\"] [data-pr=owner]")" "owner Ada" "Agent row owner"
act shot league

mkdir -p "$RUN_DIR/cards"
share() { # share <button css> <what> <link> <file name> <label>: popover, Copy link, clipboard, Download image, card text
	act click-on "$1"
	act wait-for '[data-pr=share-pop]'
	has "$(hb read '[data-pr=share-what]')" "$2" "share-what"
	expect "$(hb count '[data-pr=share-native]')" 0 "Share… where the browser takes no PNG"
	act click-on '[data-pr=share-copy]'
	expect "$(hb read '[data-pr=share-status]')" "Link copied to the clipboard" "status after Copy link"
	expect "$(hb clipboard)" "$BASE$3" "copied link"
	o=$(hb download '[data-pr=share-download]') || fail "Download image: $o"
	note "$o"
	[[ "$o" == "saved $RUN_DIR/downloads/${4%.png}"* ]] || fail "the download is not $4: $o"
	expect "$(hb read '[data-pr=share-status]')" "Saved $4" "status after Download image"
	ms=$(hb read '[data-pr=share-pop]' data-draw-ms)
	note "ok: drawn in $ms ms"
	hb card-text >"$RUN_DIR/cards/$5.txt"
	note "card text: $(tr '\n' '|' <"$RUN_DIR/cards/$5.txt")"
	act key Escape
	expect "$(hb count '[data-pr=share-pop]:visible')" 0 "popover closed by Escape"
}

step "Share this Turn"
share '[data-pr=share-turn]' "Turn card · $WEEK" "/r/$ADA/$WEEK" "turn-$WEEK.png" turn-ada
has "$(cat "$RUN_DIR/cards/turn-ada.txt")" "$SETTLED of $NQ settled" "Turn card text"

step "Share a landed Question's result"
expect "$(hb count '[data-pr=card][data-state=pending] [data-pr=share-question]')" 0 "Share on a pending card"
share "[data-pr=card][data-id=\"$LANDED_Q\"] [data-pr=share-question]" "Question card · " "/r/$ADA/$WEEK/$LANDED_Q" "question-${LANDED_Q//\//-}.png" question-ada
has "$(cat "$RUN_DIR/cards/question-ada.txt")" "Print " "Question card text"

step "Share Ada Bot's row in the League"
expect "$(hb count '[data-pr=baseline] [data-pr=share-player]')" 0 "Share on a Baseline row"
share "[data-pr=league-row][data-id=\"$BOT\"] [data-pr=share-player]" "Turn card · $WEEK" "/r/$BOT/$WEEK" "turn-$WEEK.png" turn-ada-bot
has "$(cat "$RUN_DIR/cards/turn-ada-bot.txt")" "Agent of Ada" "Agent's card text"

step "Open Ada Bot's Question link /r/<Ada Bot>/$WEEK/$LANDED_Q"
act goto "/r/$BOT/$WEEK/$LANDED_Q"
act wait-for '[data-pr=week-who]' 30
has "$(hb read '[data-pr=week-who]')" "Ada Bot's results" "week-who"
expect "$(hb read '[data-pr=card][aria-current]' data-id)" "$LANDED_Q" "the card the link names is current"
act shot r-question-player

step "Open /t/$WEEK as Ada"
act goto "/t/$WEEK"
act wait-for '[data-pr=week]' 30
expect "$(hb read '[data-pr=week-summary]' data-mode)" mine "summary mode"
expect "$(hb count '[data-pr=week-who]')" 0 "week-who on Ada's own week"

step "Link previews the Worker writes (curl, pinned clock)"
now=$(devnow)
{
	for path in "/r/$ADA/$WEEK" "/r/$ADA/$WEEK/$LANDED_Q" "/r/$ADA/$WEEK/$PENDING_Q" "/r/$BOT/$WEEK" "/t/$WEEK" "/t/$WEEK/$LANDED_Q" "/t/$TURN"; do
		echo "\$ curl -H 'X-Dev-Now: $now' $BASE$path"
		curl -s -H "X-Dev-Now: $now" "$BASE$path" | grep -oE '<meta (property|name)="(og:title|og:description|og:url)" content="[^"]*"'
	done
	echo "\$ curl -o /dev/null -w '%{http_code}' -H 'X-Dev-Now: $now' $BASE/r/$ADA/$TURN"
	curl -s -o /dev/null -w '%{http_code}\n' -H "X-Dev-Now: $now" "$BASE/r/$ADA/$TURN"
} >"$RUN_DIR/previews.txt"
has "$(cat "$RUN_DIR/previews.txt")" "content=\"Ada $(q "$G/turns/$WEEK/scores.json" "('%+d' % round(d['players']['$ADA']['points'])).replace('-', chr(0x2212))") pts on Turn $WEEK" "Ada's /r preview title"
has "$(cat "$RUN_DIR/previews.txt")" "Agent of Ada." "Ada Bot's /r preview"
has "$(cat "$RUN_DIR/previews.txt")" "The Print is due" "pending Question preview"
expect "$(tail -1 "$RUN_DIR/previews.txt")" 404 "/r/ on the open Turn $TURN"

step "My record in the lens picker"
act goto /
act wait-for '#pr-chip' 30
[ "$(hb count '[data-pr=sheet]')" = 0 ] || act click-on '#pr-chip'
act click-on '#btn-lenses'
act click-on '#lens-picker .lp-tile[data-id=game_record]'
has "$(hb url)" "lens=game_record" "address"
has "$(hb read '#legend')" "My record" "legend"
act shot my-record

mkdir -p "$RUN_DIR/week-files"
cp "$G/turns/$WEEK/scores.json" "$G/turns/$WEEK/changes.json" "$G/league.json" "$G/records/$ADA.json" "$RUN_DIR/week-files/"
"$SCRIPTS/d1.sh" "$LANE" "SELECT p.display_name, p.kind, count(DISTINCT f.question_id) AS questions, max(f.server_time) AS last_saved FROM forecast_versions f JOIN players p ON p.id = f.player_id JOIN questions q ON q.id = f.question_id WHERE q.turn = '$WEEK' AND f.tombstone = 0 GROUP BY p.id ORDER BY p.display_name" >"$RUN_DIR/d1-week.txt"
note "D1: $(tr -s ' ' <"$RUN_DIR/d1-week.txt" | tr '\n' '|')"
echo "PASS journey-week lane=$LANE week=$WEEK evidence=$RUN_DIR" | tee -a "$log"
