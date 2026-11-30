#!/usr/bin/env bash
# d1.sh <lane> "<sql>" [sqlite3 mode flag, default -header -column]
#
# Read-only query of the lane's local D1. Copies the D1 folder (with its -wal) to <lane>/d1-copy first, so the
# running Worker's file is never opened, then runs sqlite3 on the copy.
set -euo pipefail
. "$(cd "$(dirname "$0")" && pwd)/common.sh"
need_lane "${1:-}"
sql=${2:?usage: d1.sh <lane> "<sql>" [-list|-json|-csv]}
mode=${3:-}

src=$LANE_DIR/state/v3/d1/miniflare-D1DatabaseObject
[ -d "$src" ] || die "no D1 under $LANE_DIR/state; is the lane up?"
rm -rf "$LANE_DIR/d1-copy"
if [ "$(uname)" = Darwin ]; then cp -RX "$src" "$LANE_DIR/d1-copy"; else cp -R "$src" "$LANE_DIR/d1-copy"; fi
db=$(find "$LANE_DIR/d1-copy" -name '*.sqlite' ! -name metadata.sqlite | head -1)
[ -n "$db" ] || die "no D1 sqlite file in $src"
if [ -n "$mode" ]; then sqlite3 "$mode" "$db" "$sql"; else sqlite3 -header -column "$db" "$sql"; fi
