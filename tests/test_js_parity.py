"""Facts the pipeline and the browser both use, run through both: every difference fails.

The pipeline decides what a Series' source is called, what its Series measure and whether they can go negative, and writes
all three into the packet. The browser reads them there. The map's terrain art places a hex cell on the globe with a copy
of the pipeline's Albers inverse, and web/js/hex.js is a second implementation of pipeline/core/hexgrid.py, so each cell
of the shipped grid goes through both implementations. A Turn id and a Player id are written by Python and checked by
the browser and the Worker. Every test starts `node`, which the CI runner has for its other JavaScript steps.
"""

import json
import math
import subprocess
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from game import clock, players, sources, turns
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
console.log(JSON.stringify(normalizeTurn(packet).questions.map((q) => ({ id: q.series.id, name: q.series.sourceName, label: q.label, floor: q.series.nonNegative }))));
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
    def read_back(self, series: list[Series]) -> dict[str, tuple[str, str, bool]]:
        return {r["id"]: (r["name"], r["label"], r["floor"]) for r in node(NORMALIZE, packet_of(series))}

    def test_the_browser_reads_the_name_the_label_and_the_floor_each_registered_source_declares(self):
        series = [mod.SERIES[0] for mod in sources.SOURCES.values()]
        self.assertGreater(len(series), 1)
        self.assertEqual(self.read_back(series), {
            s.id: (sources.source_name(s.source), sources.source_label(s.source), sources.non_negative(s.source)) for s in series})

    def test_a_source_that_opts_out_of_the_floor_reaches_the_browser_as_able_to_go_negative(self):
        permits = sources.SOURCES["census_permits"]
        with mock.patch.object(permits, "NON_NEGATIVE", False, create=True):
            seen = self.read_back([permits.SERIES[0], sources.SOURCES["eia"].SERIES[0]])
        self.assertEqual(sorted(floor for _, _, floor in seen.values()), [False, True])
        self.assertFalse(seen[permits.SERIES[0].id][2])

    def test_a_source_registered_without_a_flag_is_floored_in_both(self):
        fake = Series("FAKE-A", "fake", Place("state", "39", "Ohio", "OH"), "widgets", 0, Adjustment.NSA, Cadence.MONTHLY, 1)
        module = SimpleNamespace(NAME="Fake source", LABEL="Fake widgets", SERIES=(fake,))
        with mock.patch.dict(sources.SOURCES, {"fake": module}):
            self.assertEqual(self.read_back([fake]), {"FAKE-A": ("Fake source", "Fake widgets", True)})


IDS = """
import { readFileSync } from "node:fs";
import { TURN_ID, parseRoute } from "./web/js/ext/predict/link.js";
const { turns, players } = JSON.parse(readFileSync(0, "utf8"));
console.log(JSON.stringify({
  turns: turns.map((t) => TURN_ID.test(t)),
  players: players.map((p) => parseRoute(`/r/${encodeURIComponent(p)}/2026-W50`) !== null),
}));
"""

TURNS = ["2026-W50", "2026-W01", "2026-W53", "1999-W09", "2026-W5", "2026-W500", "2026-w50", "26-W50", "2026-50", " 2026-W50",
         "2026-W50\n", "2026-W50/", "", "week", "2026-W5x", "\u0662\u0660\u0662\u0666-W50"]
PLAYERS = ["ada-1111", "A", "a_b-C", "0" * 64, "0" * 65, "", "a b", "a.b", "a/b", "ada\n", "\u00e9", "\u0661"]


class IdFormatsTest(unittest.TestCase):
    """game/clock.py and game/players.py write Turn and Player ids; link.js, which the browser and the Worker both import, reads them."""

    def test_the_browser_and_the_worker_accept_a_turn_id_exactly_when_the_pipeline_does(self):
        def pipeline_accepts(turn):
            try:
                clock.lock_at(turn)
            except ValueError:
                return False
            return True

        got = node(IDS, {"turns": TURNS, "players": []})["turns"]
        self.assertEqual(got, [pipeline_accepts(t) for t in TURNS])
        self.assertIn(True, got)
        self.assertIn(False, got)

    def test_the_browser_and_the_worker_accept_a_player_id_exactly_when_the_pipeline_does(self):
        got = node(IDS, {"turns": [], "players": PLAYERS})["players"]
        self.assertEqual(got, [players.ID.fullmatch(p) is not None for p in PLAYERS])
        self.assertIn(True, got)
        self.assertIn(False, got)


HEX = """
import { readFileSync } from "node:fs";
import { makeGrid } from "./web/js/hex.js";
const { grid: spec, points } = JSON.parse(readFileSync(0, "utf8"));
const grid = makeGrid(spec);
const cells = [];
for (let i = 0; i < grid.size; i++) cells.push([grid.cx(i), grid.cy(i), [0, 1, 2, 3, 4, 5].map((d) => grid.neighbour(i, d))]);
console.log(JSON.stringify({ size: grid.size, cells, at: points.map(([x, y]) => grid.cellAt(x, y)) }));
"""


class HexGridTest(unittest.TestCase):
    """web/js/hex.js is a second implementation of pipeline/core/hexgrid.py. The cell indices in world.json come from the
    pipeline and the browser finds cells and neighbours with its own copy, so both run over the shipped grid and over the
    golden fixture, on every cell and on points that sit exactly on a cell's edge, where the two languages round alike
    only by construction."""

    def points(self, grid: HexGrid) -> list[list[float]]:
        out = []
        half = math.sqrt(3) * grid.radius / 2
        for i in range(grid.size):
            x, y = grid.center(*grid.col_row(i))
            out += [[x, y], [x - half, y], [x + half, y], [x - half, y + grid.radius / 2], [x + half, y - grid.radius / 2]]
        width, height = grid.cols * math.sqrt(3) * grid.radius, grid.rows * 1.5 * grid.radius
        for k in range(4000):  # a sweep that also leaves the grid on every side
            out.append([(k * 0.6180339887 % 1.4 - 0.2) * width, (k * 0.4142135623 % 1.4 - 0.2) * height])
        return out

    def check(self, spec: dict) -> None:
        grid = HexGrid(**spec)
        points = self.points(grid)
        got = node(HEX, {"grid": spec, "points": points})
        self.assertEqual(got["size"], grid.size)
        for i, (x, y, around) in enumerate(got["cells"]):
            self.assertEqual((x, y), grid.center(*grid.col_row(i)), f"cell {i} centre")
            self.assertEqual([j for j in around if j >= 0], grid.neighbours(i), f"cell {i} neighbours")
        for (x, y), cell in zip(points, got["at"]):
            self.assertEqual(cell, grid.cell_at(x, y), f"cell_at({x}, {y})")
        self.assertIn(-1, got["at"])

    def test_the_browser_grid_places_cells_and_finds_neighbours_as_the_pipeline_grid_does(self):
        self.check(json.loads((ROOT / "web" / "data" / "world.json").read_text())["grid"])

    def test_the_browser_grid_agrees_with_the_golden_cases_the_pipeline_grid_is_pinned_to(self):
        data = json.loads((ROOT / "tests" / "fixtures" / "hex_cases.json").read_text())
        grid = HexGrid(**data["grid"])
        got = node(HEX, {"grid": data["grid"], "points": [[c["x"], c["y"]] for c in data["cell_at"]]})
        self.assertEqual(got["at"], [c["cell"] for c in data["cell_at"]])
        for case in data["neighbours"]:
            self.assertEqual([j for j in got["cells"][case["cell"]][2] if j >= 0], case["neighbours"])
        self.check(data["grid"])
        self.assertEqual(grid.size, len(got["cells"]))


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
