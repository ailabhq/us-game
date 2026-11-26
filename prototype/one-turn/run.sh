#!/bin/sh
# PROTOTYPE (fnefh/us-game#10): build a throwaway usaciv fork with the predict extension and serve it.
#   sh prototype/one-turn/run.sh          → http://localhost:8810/?variant=A  (B, C)
# Downloads usaciv (MIT) once into .usaciv/, copies its web/ into .site/, lays this prototype's web/ over it and
# adds "./predict/index.js" to the extension list. Nothing outside prototype/one-turn/ is touched.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
port=${PORT:-8810}
if [ ! -d "$here/.usaciv/usaciv/web" ]; then
  mkdir -p "$here/.usaciv"
  curl -fsSL https://karpathy.ai/usaciv/usaciv-source.zip -o "$here/.usaciv/src.zip"
  unzip -q "$here/.usaciv/src.zip" -d "$here/.usaciv"
fi
rm -rf "$here/.site"
cp -R "$here/.usaciv/usaciv/web" "$here/.site"
mkdir -p "$here/.site/js/ext" "$here/.site/data"
ln -s "$here/web/js/ext/predict" "$here/.site/js/ext/predict"   # linked, so edits show on reload
ln -s "$here/web/data/game" "$here/.site/data/game"
ext="$here/.site/js/ext/index.js"
grep -q predict "$ext" || sed -i.bak 's#"./layers/index.js"\]#"./layers/index.js", "./predict/index.js"]#' "$ext"
grep -q predict "$ext" || { echo "could not add predict to $ext" >&2; exit 1; }
echo "Prototype: http://localhost:$port/?variant=A   (also ?variant=B, ?variant=C)"
exec python3 -m http.server "$port" --bind 127.0.0.1 --directory "$here/.site"
