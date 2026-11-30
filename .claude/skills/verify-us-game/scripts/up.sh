#!/usr/bin/env bash
# up.sh <lane> [--port N] [--inspector N]
#
# Boots one isolated verification lane from the checkout you run it in (cwd): a scratch copy of web/ with the
# Turn 2026-W49 open, a local Worker (wrangler dev) on its own ports, D1 state and env file under
# /tmp/verify-us-game/<lane>/, the Turn's Questions synced, and the clock pinned (see SKILL.md, "Clock pin").
# Prints READY with the lane's origin when the Turn is playable. Touches no tracked file and no worker/.dev.vars.
set -euo pipefail
. "$(cd "$(dirname "$0")" && pwd)/common.sh"

need_lane "${1:-}"
shift
port=8801
inspector=9301
while [ $# -gt 0 ]; do
	case $1 in
		--port) port=$2; shift 2 ;;
		--inspector) inspector=$2; shift 2 ;;
		*) die "unknown option $1" ;;
	esac
done

REPO=$(git rev-parse --show-toplevel 2>/dev/null) || die "run from inside a us-game checkout"
[ -f "$REPO/worker/wrangler.toml" ] && [ -d "$REPO/game" ] || die "$REPO is not a us-game checkout"
[ -e "$LANE_DIR" ] && die "lane $LANE already exists at $LANE_DIR; run down.sh $LANE first"
port_free "$port" || die "port $port is taken: $(lsof -nP -iTCP:"$port" -sTCP:LISTEN | tail -1). Pick another with --port"
port_free "$inspector" || die "inspector port $inspector is taken. Pick another with --inspector"
pick_py
command -v tmux >/dev/null || die "tmux is required"
command -v sqlite3 >/dev/null || die "sqlite3 is required"

mkdir -p "$LANE_DIR"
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
if [ "$(uname)" = Darwin ]; then cp -RX "$REPO/web/data/game" "$LANE_DIR/game"; else cp -R "$REPO/web/data/game" "$LANE_DIR/game"; fi
ln -sfn "$LANE_DIR/game" "$LANE_DIR/web/data/game"
(cd "$REPO" && "$PY" -m game turn open --now "$PIN" --offline --data "$LANE_DIR/game") >"$LANE_DIR/turn-open.log" 2>&1
TURN=$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1]))["open"])' "$LANE_DIR/game/current.json")
read -r LOCK_AT NQ < <("$PY" -c 'import json,sys; p=json.load(open(sys.argv[1])); print(p["lock_at"], len(p["questions"]))' "$LANE_DIR/game/turns/$TURN/packet.json")

# Local D1, migrated, in the lane's own persist dir.
(cd "$REPO/worker" && npx wrangler d1 migrations apply DB --local --persist-to "$LANE_DIR/state") >"$LANE_DIR/migrate.log" 2>&1

BASE=http://127.0.0.1:$port
tmux -L "$SOCK" new-session -d -s worker -c "$REPO" \
	"npm run --prefix worker dev -- --port $port --inspector-port $inspector --ip 127.0.0.1 --assets '$LANE_DIR/web' --persist-to '$LANE_DIR/state' --env-file '$LANE_DIR/dev.vars' 2>&1 | tee '$LANE_DIR/worker.log'"
for _ in $(seq 240); do
	grep -sqE "Ready on http://[^ ]*:$port|ERROR" "$LANE_DIR/worker.log" && break
	tmux -L "$SOCK" has-session -t worker 2>/dev/null || break
	sleep 0.5
done
grep -qE "Ready on http://[^ ]*:$port" "$LANE_DIR/worker.log" || { cat "$LANE_DIR/worker.log" >&2; die "the Worker did not start"; }
[ "$(curl -s "$BASE/api/x")" = '{"error":"not_found"}' ] || die "$BASE/api/x did not answer not_found; another server may own the port"

T0=$(date +%s)
cat >"$LANE_DIR/lane.env" <<EOF
LANE=$LANE
LANE_DIR=$LANE_DIR
SOCK=$SOCK
REPO=$REPO
REPO_HEAD=$(git -C "$REPO" rev-parse --short HEAD)
BASE=$BASE
PORT=$port
INSPECTOR=$inspector
PIN=$PIN
T0=$T0
TURN=$TURN
LOCK_AT=$LOCK_AT
QUESTIONS=$NQ
OPS_TOKEN=dev-ops-token
VUG_EVIDENCE_ROOT=$VUG_EVIDENCE_ROOT
EOF

(cd "$REPO" && WORKER_ORIGIN=$BASE OPS_TOKEN=dev-ops-token "$PY" -m game questions sync --now "$(devnow)" --data "$LANE_DIR/game") >"$LANE_DIR/sync.log" 2>&1
synced=$("$SCRIPTS/d1.sh" "$LANE" "SELECT count(*) FROM questions WHERE turn = '$TURN'" -list)
[ "$synced" = "$NQ" ] || { cat "$LANE_DIR/sync.log" >&2; die "D1 holds $synced Questions for $TURN, the packet $NQ"; }
[ "$(curl -s "$BASE/data/game/current.json" | "$PY" -c 'import json,sys; print(json.load(sys.stdin)["open"])')" = "$TURN" ] \
	|| die "$BASE/data/game/current.json does not name $TURN open"

trap - ERR
echo "READY lane=$LANE base=$BASE turn=$TURN questions=$NQ lock_at=$LOCK_AT clock=$(devnow) checkout=$REPO@$(git -C "$REPO" rev-parse --short HEAD)"
echo "env: source $LANE_DIR/lane.env"
