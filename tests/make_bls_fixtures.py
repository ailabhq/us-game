"""Copy the BLS LAUS test pages from a seeded raw folder into tests/fixtures/game/raw/bls_laus.

Run tests/seed_bls_wayback.py first. Archive, index and schedule pages are copied with their
.meta.json: the pages the tests name, and each program's newest archived releases, which `fetch`
reads. A page's `fsr$ip` script variable holds the address of the machine that BLS's CDN served, so
a copy sets it to 0.0.0.0 and its .meta.json says so. The two flat files run to 10 and 40 MB, so
their copies keep only the declared Series' monthly rows for the file's last 3 months and for
October 2025, which BLS never published, if the file reaches it. A cut or edited copy keeps its URL
and capture time, and its .meta.json says what changed, so its sha256 is not the one BLS served.

    python3 tests/make_bls_fixtures.py [--raw data/raw/game/bls_laus]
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
from game.sources import _bls, bls_laus  # noqa: E402

FIXTURES = ROOT / "tests" / "fixtures" / "game" / "raw" / "bls_laus"
LAPSE_MONTH = Month(2025, 10)
MONTHS_KEPT = 3
SERVED_IP = re.compile(rb"(fsr\$ip = ')[^']*(')")
PAGES = (
    _bls.INDEX_URL.format("laus"),
    _bls.INDEX_URL.format("metro"),
    _bls.SCHEDULE_URL.format("laus"),
    _bls.SCHEDULE_URL.format("metro"),
    _bls.ARCHIVE_URL + "laus_01182008.htm",
    _bls.ARCHIVE_URL + "laus_07182013.htm",
    _bls.ARCHIVE_URL + "laus_12112025.htm",
    _bls.ARCHIVE_URL + "laus_01072026.htm",
    _bls.ARCHIVE_URL + "metro_01292008.htm",
    _bls.ARCHIVE_URL + "metro_01162026.htm",
)
FLAT_FILES = (bls_laus.STATES_FILE, bls_laus.unadjusted_file(2026))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--raw", type=Path, default=ROOT / "data" / "raw" / "game" / "bls_laus")
    args = parser.parse_args()
    FIXTURES.mkdir(parents=True, exist_ok=True)
    get = raw.offline(args.raw)
    newest = [a.url for program in ("laus", "metro") for a in _bls.archive(get, program)[-bls_laus.FETCH_RELEASES:]]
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
    declared = {s.id for s in bls_laus.SERIES}
    for flat in FLAT_FILES:
        name = raw.file_name(_bls.FLAT_URL.format("la", flat))
        lines = (args.raw / name).read_bytes().decode("ascii").splitlines(keepends=True)
        rows = [line for line in lines[1:] if line.split("\t")[0].strip() in declared and "\tM13\t" not in line]
        first = sorted({_month(line) for line in rows})[-MONTHS_KEPT]
        kept = [lines[0]] + [line for line in rows if _month(line) >= first or _month(line) == LAPSE_MONTH]
        (FIXTURES / name).write_bytes("".join(kept).encode("ascii"))
        meta = json.loads((args.raw / f"{name}.meta.json").read_text(encoding="utf-8"))
        months = ", ".join(str(m) for m in sorted({_month(line) for line in kept[1:]}))
        meta["cut"] = f"only the declared Series' rows for {months}"
        (FIXTURES / f"{name}.meta.json").write_text(json.dumps(meta) + "\n", encoding="utf-8")
    print(f"copied {len(pages)} pages and cut {len(FLAT_FILES)} flat files into {FIXTURES}")
    return 0


def _month(line: str) -> Month:
    _, year, period = (f.strip() for f in line.split("\t")[:3])
    return Month(int(year), int(period[1:]))


if __name__ == "__main__":
    sys.exit(main())
