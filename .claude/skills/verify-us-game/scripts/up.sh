#!/usr/bin/env bash
# up.sh <lane> [--after-lock] [--port N] [--inspector N]
#
# Boots one isolated verification lane from the checkout you run it in (cwd): a scratch copy of web/ with the
# Turn 2026-W49 open, a local Worker (wrangler dev) on its own ports, D1 state and env file under
# /tmp/verify-us-game/<lane>/, the Turn's Questions synced, and the clock pinned (see SKILL.md, "Clock pin").
# Prints READY with the lane's origin when the Turn is playable. Touches no tracked file and no worker/.dev.vars.
#
# Ports: the Worker takes the first free port in 8801-8899 and its inspector the first free one in 9301-9399, where
# free means nothing listens on it and no other lane under /tmp/verify-us-game claims it in its ports file (ports.py
# picks under a lock, so lanes booted at the same moment get different ports). --port and --inspector give a port
# instead, refused when taken. The picks go to <lane>/ports and lane.env (PORT, INSPECTOR) and READY prints base=.
#
# --after-lock boots the post-Lock lane instead (SKILL.md, "Post-Lock lane"): Turn 2026-W50 open, Players save
# Forecasts in it through the API (seed_week.py), then the weekly cycle runs on the scratch copy (stamp, lock commit,
# turn baselines, turn open 2026-W51, prints poll on saved pages, players export, settle, league build, feeds build),
# and the clock is pinned at 2026-12-09T05:00Z: 2026-W50 locked, its EIA Release landed, its claims Release pending.
set -euo pipefail
. "$(cd "$(dirname "$0")" && pwd)/common.sh"

need_lane "${1:-}"
shift
# Port ranges for picking, apart from browser.sh (hb 47400-47899, its GitHub stub +1000) and run_tester.py.
port=8801-8899
inspector=9301-9399
calendar=46900-47399
after_lock=
while [ $# -gt 0 ]; do
	case $1 in
		--port) port=$2; shift 2 ;;
		--inspector) inspector=$2; shift 2 ;;
		--after-lock) after_lock=1; shift ;;
		*) die "unknown option $1" ;;
	esac
done

REPO=$(git rev-parse --show-toplevel 2>/dev/null) || die "run from inside a us-game checkout"
[ -f "$REPO/worker/wrangler.toml" ] && [ -d "$REPO/game" ] || die "$REPO is not a us-game checkout"
[ -e "$LANE_DIR" ] && die "lane $LANE already exists at $LANE_DIR; run down.sh $LANE first"
pick_py
command -v tmux >/dev/null || die "tmux is required"
command -v sqlite3 >/dev/null || die "sqlite3 is required"

# The lane's ports: given ones checked, the rest picked free, and all claimed in <lane>/ports (ports.py).
mkdir -p "$LANE_DIR"
"$PY" "$SCRIPTS/ports.py" "$LANE_DIR" PORT="$port" INSPECTOR="$inspector" ${after_lock:+CALENDAR=$calendar} || { rmdir "$LANE_DIR"; exit 1; }
# shellcheck disable=SC1091
. "$LANE_DIR/ports"

# The post-Lock timeline, on the committed fixtures: 2026-W50 opens at the 2026-W49 Lock and locks 2026-12-07T05:00Z;
# its EIA Release is Tue 8 Dec 15:00Z (tests/game/make_raw.py saves that page) and its claims Release Fri 11 Dec.
if [ -n "$after_lock" ]; then
	PIN=2026-11-30T05:00:00Z
	SAVE_AT=2026-12-02T12:00:00.000Z
	STAMP_AT=2026-12-07T05:05:00Z
	WEEK_PIN=2026-12-09T05:00:00Z
fi

trap 'echo "up.sh failed; logs in $LANE_DIR. Run down.sh $LANE before trying again." >&2' ERR

if [ ! -x "$REPO/worker/node_modules/.bin/wrangler" ]; then
	echo "installing worker dependencies (npm ci --prefix worker)"
	npm ci --prefix "$REPO/worker" >"$LANE_DIR/npm-ci.log" 2>&1
fi

cp "$REPO/worker/.dev.vars.example" "$LANE_DIR/dev.vars"
grep -qx 'DEV_AUTH=1' "$LANE_DIR/dev.vars" && grep -qx 'DEV_CLOCK=1' "$LANE_DIR/dev.vars" \
	|| die "worker/.dev.vars.example no longer sets DEV_AUTH=1 and DEV_CLOCK=1; the sign-in stub and clock pin need both"

# Scratch site: every file of web/ linked, except data/game, which is a copy with the Turn opened in it.
mkdir -p "$LANE_DIR/web/data"
for f in "$REPO"/web/*; do [ "$(basename "$f")" = data ] || ln -sfn "$f" "$LANE_DIR/web/"; done
for f in "$REPO"/web/data/*; do [ "$(basename "$f")" = game ] || ln -sfn "$f" "$LANE_DIR/web/data/"; done
copy_tree() { if [ "$(uname)" = Darwin ]; then cp -RX "$1" "$2"; else cp -R "$1" "$2"; fi; }
copy_tree "$REPO/web/data/game" "$LANE_DIR/game"
ln -sfn "$LANE_DIR/game" "$LANE_DIR/web/data/game"
# Workers refuse an asset over 25 MiB and wrangler dev then does not start. The committed raw agency pages under
# turns/*/prints/<sha256>.gz (provenance for `prints`; no page or Worker route reads them) can pass that, so the scratch copy drops them.
find "$LANE_DIR/game" -type f -size +26214400c -print -delete | sed 's/^/dropped over 25 MiB: /' >"$LANE_DIR/dropped-assets.log"
# A post-Lock lane scores only its own Players: of the committed Turns it keeps the 2026-W50 packet and, once the real Release has
# landed, its prints/ (the committed ledger already holds those Prints, so `prints poll` would write none), and no League.
if [ -n "$after_lock" ]; then
	for t in "$LANE_DIR"/game/turns/*; do
		if [ "$(basename "$t")" = 2026-W50 ]; then find "$t" -mindepth 1 ! -name packet.json ! -path "$t/prints" ! -path "$t/prints/*" -delete; else rm -rf "$t"; fi
	done
	rm -rf "$LANE_DIR/game/league.json" "$LANE_DIR/game/records"
fi
(cd "$REPO" && "$PY" -m game turn open --now "$PIN" --offline --data "$LANE_DIR/game") >"$LANE_DIR/turn-open.log" 2>&1

# The stamp sends the Lock's digest to OpenTimestamps calendars; a post-Lock lane points it at the repo's stub calendar.
if [ -n "$after_lock" ]; then
	echo "OTS_CALENDARS=http://127.0.0.1:$CALENDAR/a,http://127.0.0.1:$CALENDAR/b" >>"$LANE_DIR/dev.vars"
	tmux -L "$SOCK" new-session -d -s calendar -c "$REPO" \
		"'$PY' -m tests.game.stub_calendar --port $CALENDAR --confirm-file '$LANE_DIR/confirm.flag' >'$LANE_DIR/calendar.log' 2>&1"
fi

# Local D1, migrated, in the lane's own persist dir.
(cd "$REPO/worker" && npx wrangler d1 migrations apply DB --local --persist-to "$LANE_DIR/state") >"$LANE_DIR/migrate.log" 2>&1

BASE=http://127.0.0.1:$PORT
tmux -L "$SOCK" new-session -d -s worker -c "$REPO" \
	"npm run --prefix worker dev -- --port $PORT --inspector-port $INSPECTOR --ip 127.0.0.1 --assets '$LANE_DIR/web' --persist-to '$LANE_DIR/state' --env-file '$LANE_DIR/dev.vars' 2>&1 | tee '$LANE_DIR/worker.log'"
for _ in $(seq 240); do
	grep -sqE "Ready on http://[^ ]*:$PORT|ERROR" "$LANE_DIR/worker.log" && break
	tmux -L "$SOCK" has-session -t worker 2>/dev/null || break
	sleep 0.5
done
grep -qE "Ready on http://[^ ]*:$PORT" "$LANE_DIR/worker.log" || { cat "$LANE_DIR/worker.log" >&2; die "the Worker did not start"; }
[ "$(curl -s "$BASE/api/x")" = '{"error":"not_found"}' ] || die "$BASE/api/x did not answer not_found; another server may own the port"

# lane.env from the open Turn in the scratch copy and the clock pin; WEEK and WEEK_LOCK_AT only on a post-Lock lane.
write_env() {
	TURN=$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1]))["open"])' "$LANE_DIR/game/current.json")
	read -r LOCK_AT NQ < <("$PY" -c 'import json,sys; p=json.load(open(sys.argv[1])); print(p["lock_at"], len(p["questions"]))' "$LANE_DIR/game/turns/$TURN/packet.json")
	T0=$(date +%s)
	cat >"$LANE_DIR/lane.env" <<EOF
LANE=$LANE
LANE_DIR=$LANE_DIR
SOCK=$SOCK
REPO=$REPO
REPO_HEAD=$(git -C "$REPO" rev-parse --short HEAD)
BASE=$BASE
PORT=$PORT
INSPECTOR=$INSPECTOR
PIN=$PIN
T0=$T0
TURN=$TURN
LOCK_AT=$LOCK_AT
QUESTIONS=$NQ
OPS_TOKEN=dev-ops-token
VUG_EVIDENCE_ROOT=$VUG_EVIDENCE_ROOT
EOF
	[ -z "${WEEK:-}" ] || printf 'WEEK=%s\nWEEK_LOCK_AT=%s\n' "$WEEK" "$WEEK_LOCK_AT" >>"$LANE_DIR/lane.env"
}
write_env
export WORKER_ORIGIN=$BASE OPS_TOKEN=dev-ops-token
(cd "$REPO" && "$PY" -m game questions sync --now "$(devnow)" --data "$LANE_DIR/game") >"$LANE_DIR/sync.log" 2>&1

if [ -n "$after_lock" ]; then
	log=$LANE_DIR/week.log
	game() { echo "\$ python3 -m game $*" >>"$log"; (cd "$REPO" && "$PY" -m game "$@") >>"$log" 2>&1 || { tail -20 "$log" >&2; die "python3 -m game $1 $2 failed; see $log"; }; }
	data=(--data "$LANE_DIR/game")
	ledger=(--ledger "$LANE_DIR/game/series")
	WEEK=$TURN
	WEEK_LOCK_AT=$LOCK_AT
	"$PY" "$SCRIPTS/seed_week.py" "$LANE" --now "$SAVE_AT" >"$LANE_DIR/seed.log" 2>&1 || { cat "$LANE_DIR/seed.log" >&2; die "seed_week.py failed"; }
	ms=$("$PY" -c 'import datetime,sys; print(int(datetime.datetime.fromisoformat(sys.argv[1].replace("Z","+00:00")).timestamp()*1000))' "$STAMP_AT")
	stamp=$(curl -s "$BASE/cdn-cgi/handler/scheduled?cron=*/5+4-6+*+*+MON&time=$ms&format=json")
	echo "stamp at $STAMP_AT: $stamp" >>"$log"
	[[ "$stamp" == *'"outcome":"ok"'* ]] || die "the Worker's scheduled stamp answered $stamp"
	game lock commit --now "$STAMP_AT" "${data[@]}"
	tmux -L "$SOCK" kill-session -t calendar 2>/dev/null || true
	game turn baselines --now "$STAMP_AT" --offline "${data[@]}" "${ledger[@]}"
	game turn open --now "$STAMP_AT" --offline "${data[@]}" "${ledger[@]}"
	game questions sync --now "$STAMP_AT" "${data[@]}"
	mkdir -p "$LANE_DIR/raw" && copy_tree "$REPO/tests/fixtures/game/raw/." "$LANE_DIR/raw/"
	(cd "$REPO" && "$PY" -m tests.game.make_raw "$LANE_DIR/raw") >>"$log" 2>&1
	game prints poll --now "$WEEK_PIN" --offline --raw "$LANE_DIR/raw" "${data[@]}" "${ledger[@]}"
	game players export "${data[@]}"
	game settle --now "$WEEK_PIN" "${data[@]}" "${ledger[@]}"
	game league build "${data[@]}"
	game feeds build --site "$BASE" --now "$WEEK_PIN" "${data[@]}"
	PIN=$WEEK_PIN
	write_env
	read -r settled pending nplayers < <("$PY" -c 'import json,sys; s=json.load(open(sys.argv[1])); st=[q["status"] for q in s["questions"]]; print(st.count("settled"), st.count("pending"), len(s["players"]))' "$LANE_DIR/game/turns/$WEEK/scores.json")
	[ "$settled" -gt 0 ] || die "$WEEK/scores.json settles no Question; see $log"
fi

synced=$("$SCRIPTS/d1.sh" "$LANE" "SELECT count(*) FROM questions WHERE turn = '$TURN'" -list)
[ "$synced" = "$NQ" ] || { cat "$LANE_DIR/sync.log" >&2; die "D1 holds $synced Questions for $TURN, the packet $NQ"; }
[ "$(curl -s "$BASE/data/game/current.json" | "$PY" -c 'import json,sys; print(json.load(sys.stdin)["open"])')" = "$TURN" ] \
	|| die "$BASE/data/game/current.json does not name $TURN open"

trap - ERR
week=
[ -z "$after_lock" ] || week=" week=$WEEK week_lock_at=$WEEK_LOCK_AT settled=$settled pending=$pending players=$nplayers"
echo "READY lane=$LANE base=$BASE turn=$TURN questions=$NQ lock_at=$LOCK_AT$week clock=$(devnow) checkout=$REPO@$(git -C "$REPO" rev-parse --short HEAD)"
echo "env: source $LANE_DIR/lane.env"
