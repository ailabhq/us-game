"""Facts the pipeline and the browser both use, run through both: every difference fails.

The pipeline decides what a Series' source is called and whether its Series can go negative, and writes both into the
packet. The browser reads them there. The map's terrain art places a hex cell on the globe with a copy of the pipeline's
Albers inverse, so each cell of the shipped grid goes through both implementations. Both tests start `node`, which the
CI runner has for its other JavaScript steps.
"""

import json
import math
import subprocess
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from game import sources, turns
from game.model import Adjustment, Cadence, Place, Series
from pipeline.core.geo import Albers, MapProjection
from pipeline.core.hexgrid import HexGrid

ROOT = Path(__file__).resolve().parents[1]


def node(script: str, payload) -> object:
    done = subprocess.run(["node", "--input-type=module", "-e", script], input=json.dumps(payload), cwd=ROOT,
                          capture_output=True, text=True, check=False)
    if done.returncode:
        raise AssertionError(f"node failed:\n{done.stderr}")
    return json.loads(done.stdout)


NORMALIZE = """
import { readFileSync } from "node:fs";
import { normalizeTurn } from "./web/js/ext/predict/data.js";
const packet = JSON.parse(readFileSync(0, "utf8"));
console.log(JSON.stringify(normalizeTurn(packet).questions.map((q) => ({ id: q.series.id, name: q.series.sourceName, floor: q.series.nonNegative }))));
"""


def packet_of(series: list[Series]) -> dict:
    return {
        "turn": "2026-W50", "lock_at": "2026-12-07T05:00:00.000Z", "as_of": "2026-12-07T05:00:00.000Z",
        "questions": [{
            "id": f"{s.id}/2026-12-07", "series": turns.packet_series(s), "period": "2026-12-07", "scale": 1,
            "release": {"id": "r", "at": "2026-12-08T15:00:00.000Z"}, "history": [],
            "naive": {"value": 1, "period": "2026-11-30", "seasonal_year": None, "years_back": None},
            "spread": {"low": 1, "median": 1, "high": 1},
        } for s in series],
    }


class SourceFactsTest(unittest.TestCase):
    def read_back(self, series: list[Series]) -> dict[str, tuple[str, bool]]:
        return {r["id"]: (r["name"], r["floor"]) for r in node(NORMALIZE, packet_of(series))}

    def test_the_browser_reads_the_name_and_the_floor_each_registered_source_declares(self):
        series = [mod.SERIES[0] for mod in sources.SOURCES.values()]
        self.assertGreater(len(series), 1)
        self.assertEqual(self.read_back(series), {s.id: (sources.source_name(s.source), sources.non_negative(s.source)) for s in series})

    def test_a_source_that_opts_out_of_the_floor_reaches_the_browser_as_able_to_go_negative(self):
        permits = sources.SOURCES["census_permits"]
        with mock.patch.object(permits, "NON_NEGATIVE", False, create=True):
            seen = self.read_back([permits.SERIES[0], sources.SOURCES["eia"].SERIES[0]])
        self.assertEqual(sorted(floor for _, floor in seen.values()), [False, True])
        self.assertFalse(seen[permits.SERIES[0].id][1])

    def test_a_source_registered_without_a_flag_is_floored_in_both(self):
        fake = Series("FAKE-A", "fake", Place("state", "39", "Ohio", "OH"), "widgets", 0, Adjustment.NSA, Cadence.MONTHLY, 1)
        module = SimpleNamespace(NAME="Fake source", SERIES=(fake,))
        with mock.patch.dict(sources.SOURCES, {"fake": module}):
            self.assertEqual(self.read_back([fake]), {"FAKE-A": ("Fake source", True)})


GEOGRAPHY = """
import { readFileSync } from "node:fs";
import { ALBERS, SHIPPED_PROJ, geo, lonLatOf } from "./web/js/render/art/geography.js";
import { makeGrid } from "./web/js/hex.js";
const { radius, cols, rows, margin } = JSON.parse(readFileSync(0, "utf8"));
const grid = makeGrid({ radius, cols, rows });
const world = { raw: { margin }, grid };
const cells = [];
for (let i = 0; i < grid.size; i++) {
  const x = grid.cx(i), y = grid.cy(i), t = geo(world, i);
  cells.push([x, y, ...lonLatOf(SHIPPED_PROJ, x, y), t.lon[i], t.lat[i]]);
}
console.log(JSON.stringify({ albers: ALBERS, projection: SHIPPED_PROJ, cells }));
"""

DEGREES = 1e-9
FLOAT32_DEGREES = 2e-5


class GeographyTest(unittest.TestCase):
    def test_every_cell_of_the_shipped_grid_lands_on_the_same_lon_and_lat_in_the_pipeline_and_the_browser(self):
        world = json.loads((ROOT / "web" / "data" / "world.json").read_text())
        grid = HexGrid(**world["grid"])
        got = node(GEOGRAPHY, {**world["grid"], "margin": world["margin"]})
        self.assertEqual(len(got["cells"]), grid.size)

        p = got["projection"]
        proj = MapProjection(p["min_x"], p["max_y"], p["margin"])
        albers = Albers()
        for name, value in (("n", albers.n), ("c", albers.c), ("rho0", albers.rho0)):
            self.assertAlmostEqual(got["albers"][name], value, delta=1e-9, msg=name)
        self.assertAlmostEqual(math.radians(got["albers"]["lon0"]), albers.lon0, delta=1e-12)

        worst = 0.0
        for i, (x, y, lon, lat, table_lon, table_lat) in enumerate(got["cells"]):
            want_x, want_y = grid.center(*grid.col_row(i))
            self.assertAlmostEqual(x, want_x, delta=1e-9, msg=f"cell {i} x")
            self.assertAlmostEqual(y, want_y, delta=1e-9, msg=f"cell {i} y")
            want_lon, want_lat = proj.inverse(want_x, want_y)
            worst = max(worst, abs(lon - want_lon), abs(lat - want_lat))
            self.assertAlmostEqual(lon, want_lon, delta=DEGREES, msg=f"cell {i} lon")
            self.assertAlmostEqual(lat, want_lat, delta=DEGREES, msg=f"cell {i} lat")
            self.assertAlmostEqual(table_lon, want_lon, delta=FLOAT32_DEGREES, msg=f"cell {i} cached lon")
            self.assertAlmostEqual(table_lat, want_lat, delta=FLOAT32_DEGREES, msg=f"cell {i} cached lat")
        self.assertLess(worst, DEGREES)

    def test_the_shipped_projection_puts_each_big_metro_of_cities_json_at_its_real_lon_and_lat(self):
        """world.json carries no projection, so the browser holds the shipped one; a rebuilt grid that moved it would
        move every city in cities.json (map km) off its real lon/lat."""
        world = json.loads((ROOT / "web" / "data" / "world.json").read_text())
        got = node(GEOGRAPHY, {**world["grid"], "margin": world["margin"]})["projection"]
        proj = MapProjection(got["min_x"], got["max_y"], got["margin"])
        real = {"New York": (-74.0, 40.7), "Los Angeles": (-118.2, 34.1), "Chicago": (-87.6, 41.9), "Houston": (-95.4, 29.8),
                "Seattle": (-122.3, 47.6), "Miami": (-80.2, 25.8), "Denver": (-105.0, 39.7)}
        cities = {c["name"]: c for c in json.loads((ROOT / "web" / "data" / "cities.json").read_text()) if c.get("metro")}
        for name, (lon, lat) in real.items():
            lon_at, lat_at = proj.inverse(cities[name]["x"], cities[name]["y"])
            self.assertAlmostEqual(lon_at, lon, delta=0.5, msg=name)
            self.assertAlmostEqual(lat_at, lat, delta=0.5, msg=name)


if __name__ == "__main__":
    unittest.main()
