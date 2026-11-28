"""Builds the saved EIA pages that the weekly cycle's `prints poll --offline` reads for week 2026-W50.

The committed fixture in tests/fixtures/game/raw/eia ends on 23 November 2026, so no Question of
2026-W50 has a Print in it. This writes a copy whose area page drops its first two weeks and adds
two, so the latest week is 7 December 2026 and its Release Date is 8 December. The four weeks kept
hold the values the committed ledger holds, and each added week is the last value plus 1% and 2%
(or NA where the Series prints NA). The page's `fetched_at` is 2026-12-08T16:00Z, after the Lock
at 2026-12-07T05:00Z. The schedule page is copied unchanged.

    mkdir -p <out dir> && cp -R tests/fixtures/game/raw/. <out dir>/
    python3 -m tests.game.make_raw <out dir>

The first command copies every source's saved pages, because `prints poll` also refreshes the next
Turn, which reads every source's schedule page. This script then replaces `<out dir>/eia`. Run
`python3 -m game prints poll --offline --raw <out dir> --now 2026-12-09T05:00Z`.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / "fixtures" / "game" / "raw" / "eia"
AREA = "www.eia.gov_dnav_pet_pet_pri_gnd_a_epmr_pte_dpgal_w.htm"
SCHEDULE = "www.eia.gov_petroleum_gasdiesel_schedule.php"
WEEK_ENDS = ["11/02/26", "11/09/26", "11/16/26", "11/23/26", "11/30/26", "12/07/26"]
FETCHED_AT = "2026-12-08T16:00:00.000000Z"

CELL = re.compile(r'<td width="76" class="(?:DataB|Current2)">([^<]*)</td>')
SIX_CELLS = re.compile(r"((?:[ \t]*<td width=\"76\" class=\"(?:DataB|Current2)\">[^<]*</td>[ \t]*\n?){6})")


def _row(match: re.Match) -> str:
    kept = CELL.findall(match[0])[2:]
    last = float(kept[-1]) if re.fullmatch(r"\d+\.\d+", kept[-1]) else None
    added = [f"{last * 1.01:.3f}", f"{last * 1.02:.3f}"] if last else ["NA", "NA"]
    cells = iter(kept + added)
    classes = iter(["DataB"] * 5 + ["Current2"])
    return "".join(f'\t\t\t<td width="76" class="{next(classes)}">{next(cells)}</td>\n' for _ in range(6))


def build(out: Path) -> list[str]:
    """Writes <out>/eia and returns the Release Dates and week-ending dates on the page."""
    folder = out / "eia"
    folder.mkdir(parents=True, exist_ok=True)
    html = (SOURCE / AREA).read_text(encoding="utf-8")
    weeks = iter(WEEK_ENDS)
    html = re.sub(r'(<th class="Series5">)[^<]*(</th>)', lambda m: m[1] + next(weeks) + m[2], html)
    html = SIX_CELLS.sub(_row, html)
    html = html.replace("Release Date: 11/24/2026", "Release Date: 12/8/2026")
    html = html.replace("Release Date: 12/1/2026", "Release Date: 12/15/2026")
    (folder / AREA).write_text(html, encoding="utf-8")
    meta = json.loads((SOURCE / f"{AREA}.meta.json").read_text())
    meta["fetched_at"] = FETCHED_AT
    (folder / f"{AREA}.meta.json").write_text(json.dumps(meta) + "\n")
    for name in (SCHEDULE, f"{SCHEDULE}.meta.json"):
        (folder / name).write_bytes((SOURCE / name).read_bytes())
    return re.findall(r"Release Date: [\d/]+", html) + re.findall(r'class="Series5">([^<]*)', html)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("out", type=Path, help="folder to write; the pages go in <out>/eia")
    args = parser.parse_args()
    print("\n".join(build(args.out)))


if __name__ == "__main__":
    main()
