"""Score and Points against the shared cases in tests/fixtures/game/scoring_cases.json."""

import contextlib
import io
import json
import math
import unittest
from pathlib import Path

from game.__main__ import main
from game.model import Forecast
from game.scoring import settle, wis

CASES = json.loads((Path(__file__).parents[1] / "fixtures" / "game" / "scoring_cases.json").read_text())["cases"]


class ScoringCasesTest(unittest.TestCase):
    def test_every_shared_case(self):
        for case in CASES:
            with self.subTest(case["name"]):
                f = Forecast(case["low"], case["median"], case["high"])
                r = settle(f, Forecast.point(case["naive"]), case["print"], case["scale"])
                if case["print"] is None:
                    self.assertIsNone(r.score)
                    self.assertIsNone(r.score_naive)
                    self.assertEqual(r.points, 0)
                else:
                    self.assertAlmostEqual(r.score, case["score"], places=9)
                    self.assertAlmostEqual(r.score_naive, case["score_naive"], places=9)
                    self.assertAlmostEqual(r.points, case["points"], places=6)


class ScoreTest(unittest.TestCase):
    def test_point_forecast_scores_its_absolute_miss(self):
        for m, y in [(4.3, 4.3), (4.1, 4.3), (4.5, 4.3), (23000, 23563), (-1.0, 2.5), (2.511, 2.445)]:
            with self.subTest(median=m, y=y):
                self.assertAlmostEqual(wis(Forecast.point(m), y), abs(y - m), places=12)

    def test_copying_naive_earns_zero_points(self):
        r = settle(Forecast.point(4.4), Forecast.point(4.4), 4.3, 0.15)
        self.assertEqual(r.points, 0)

    def test_forecast_refuses_an_unordered_range(self):
        for low, median, high in [(4.4, 4.3, 4.5), (4.1, 4.5, 4.4), (4.5, 4.3, 4.1), (math.nan, 4.3, 4.4)]:
            with self.subTest(low=low, median=median, high=high), self.assertRaises(ValueError):
                Forecast(low, median, high)


class ScoreCommandTest(unittest.TestCase):
    ARGS = {"--low": "4.1", "--median": "4.3", "--high": "4.5", "--print": "4.4", "--naive": "4.2", "--scale": "0.15"}

    def run_cli(self, **changes):
        args = self.ARGS | changes
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = main(["score", *[f"{flag}={value}" for flag, value in args.items()]])
            except SystemExit as exc:
                code = exc.code
        return code, out.getvalue(), err.getvalue()

    def test_a_finite_forecast_scores(self):
        code, out, _ = self.run_cli()
        self.assertEqual(code, 0)
        self.assertIn("points:", out)

    def test_a_non_finite_argument_is_refused(self):
        for flag in self.ARGS:
            for text in ("nan", "inf", "-inf"):
                with self.subTest(flag=flag, value=text):
                    code, out, err = self.run_cli(**{flag: text})
                    self.assertNotEqual(code, 0)
                    self.assertEqual(out, "")
                    self.assertIn("finite", err)


if __name__ == "__main__":
    unittest.main()
