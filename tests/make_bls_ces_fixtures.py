"""Copy the BLS CES test pages from a seeded raw folder into tests/fixtures/game/raw/bls_ces.

Run tests/seed_bls_wayback.py first, for `backfill bls_ces` and `fetch bls_ces`. Archive, index and
schedule pages are copied with their .meta.json: the pages the tests name, and each program's newest
archived releases, which `fetch` reads. A page's `fsr$ip` script variable holds the address of the
machine that BLS's CDN served, so a copy sets it to 0.0.0.0 and its .meta.json says so. The flat file
`sm.data.0.Current` runs to hundreds of MB, so its copy keeps only the declared Series' monthly rows for
the file's last 3 months. A cut or edited copy keeps its URL and capture time, and its .meta.json says
what changed, so its sha256 is not the one BLS served.

    python3 tests/make_bls_ces_fixtures.py [--raw data/raw/game/bls_ces]
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from game import raw  # noqa: E402
from game.model import Month  # noqa: E402
from game.sources import _bls, bls_ces  # noqa: E402

FIXTURES = ROOT / "tests" / "fixtures" / "game" / "raw" / "bls_ces"
MONTHS_KEPT = 3
SERVED_IP = re.compile(rb"(fsr\$ip = ')[^']*(')")
PAGES = (
    _bls.INDEX_URL.format("laus"),
    _bls.INDEX_URL.format("metro"),
    _bls.SCHEDULE_URL.format("laus"),
    _bls.SCHEDULE_URL.format("metro"),
    _bls.ARCHIVE_URL + "laus_01182008.htm",
    _bls.ARCHIVE_URL + "laus_07182013.htm",
    _bls.ARCHIVE_URL + "laus_05222020.htm",
    _bls.ARCHIVE_URL + "laus_04212023.htm",
    _bls.ARCHIVE_URL + "laus_12112025.htm",
    _bls.ARCHIVE_URL + "laus_01072026.htm",
    _bls.ARCHIVE_URL + "metro_01292008.htm",
    _bls.ARCHIVE_URL + "metro_03192010.htm",
    _bls.ARCHIVE_URL + "metro_06282017.htm",
    _bls.ARCHIVE_URL + "metro_05032023.htm",
    _bls.ARCHIVE_URL + "metro_01162026.htm",
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--raw", type=Path, default=ROOT / "data" / "raw" / "game" / "bls_ces")
    args = parser.parse_args()
    FIXTURES.mkdir(parents=True, exist_ok=True)
    get = raw.offline(args.raw)
    newest = [a.url for program in ("laus", "metro") for a in _bls.archive(get, program)[-bls_ces.FETCH_RELEASES:]]
    pages = (*PAGES, *newest)
    for url in pages:
        name = raw.file_name(url)
        body = (args.raw / name).read_bytes()
        clean = SERVED_IP.sub(rb"\g<1>0.0.0.0\g<2>", body)
        (FIXTURES / name).write_bytes(clean)
        if clean == body:
            shutil.copyfile(args.raw / f"{name}.meta.json", FIXTURES / f"{name}.meta.json")
            continue
        meta = json.loads((args.raw / f"{name}.meta.json").read_text(encoding="utf-8"))
        meta["edited"] = "the fsr$ip address set to 0.0.0.0"
        (FIXTURES / f"{name}.meta.json").write_text(json.dumps(meta) + "\n", encoding="utf-8")
    name = raw.file_name(_bls.CES_FLAT)
    declared = {s.id for s in bls_ces.SERIES}
    kept = []
    with open(args.raw / name, "rb") as flat:
        header = flat.readline()
        for line in flat:
            if line[:20].decode("ascii") in declared and b"\tM13\t" not in line:
                kept.append(line)
    first = sorted({_month(line) for line in kept})[-MONTHS_KEPT]
    kept = [line for line in kept if _month(line) >= first]
    (FIXTURES / name).write_bytes(header + b"".join(kept))
    meta = json.loads((args.raw / f"{name}.meta.json").read_text(encoding="utf-8"))
    months = ", ".join(str(m) for m in sorted({_month(line) for line in kept}))
    meta["cut"] = f"only the declared Series' rows for {months}"
    (FIXTURES / f"{name}.meta.json").write_text(json.dumps(meta) + "\n", encoding="utf-8")
    print(f"copied {len(pages)} pages and cut the flat file into {FIXTURES}")
    return 0


def _month(line: bytes) -> Month:
    _, year, period = (f.strip() for f in line.decode("ascii").split("\t")[:3])
    return Month(int(year), int(period[1:]))


if __name__ == "__main__":
    sys.exit(main())
