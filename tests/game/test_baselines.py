"""Naive, Spread, scale and eligibility, per tickets #5 and #14 and #24 item 6."""

import re
import unittest
from dataclasses import replace
from datetime import UTC, date, datetime
from types import SimpleNamespace
from unittest import mock

from game import sources
from game.baselines import Ineligible, baselines, eligible, naive, printed, scale, spread
from game.model import Adjustment, Cadence, Month, Place, Print, Series, Week

SEEN = datetime(2020, 1, 1, tzinfo=UTC)
SOURCE = "test"  # the source of every Series built here; it is registered for the module, as a real Series' source always is


def setUpModule():
    registry = mock.patch.dict(sources.SOURCES, {SOURCE: SimpleNamespace(NAME="Test source", LABEL="Test", SERIES=())})
    registry.start()
    unittest.addModuleCleanup(registry.stop)


def series(adjustment, cadence=Cadence.MONTHLY, decimals=1):
    week_ends = "Saturday" if cadence is Cadence.WEEKLY else None
    return Series("T", SOURCE, Place("state", "t", "Test", "OH"), "percent", decimals, adjustment, cadence, 1, week_ends=week_ends)


def prints(values):
    return [Print("T", p, v, None if v is not None else "footnote X", "r", SEEN) for p, v in values.items()]


def months(first, count):
    out = [first]
    while len(out) < count:
        out.append(out[-1].next())
    return out


class NaiveTest(unittest.TestCase):
    def test_sa_uses_the_latest_value_alone(self):
        values = {Month(2026, 1): 4.1, Month(2026, 2): 4.4, Month(2026, 3): 4.2}
        n = naive(series(Adjustment.SA), values, Month(2026, 4))
        self.assertEqual((n.value, n.period, n.seasonal_year), (4.2, Month(2026, 3), None))

    def test_nsa_adds_the_change_over_the_same_stretch_a_year_earlier(self):
        values = {Month(2025, 9): 4.2, Month(2025, 10): 4.0, Month(2026, 9): 4.0}
        n = naive(series(Adjustment.NSA), values, Month(2026, 10))
        self.assertEqual((n.value, n.period, n.seasonal_year), (3.8, Month(2026, 9), 2025))

    def test_october_2025_gap_falls_back_to_2024(self):
        values = printed(prints({
            Month(2024, 9): 4.1, Month(2024, 10): 3.9, Month(2024, 11): 3.8,
            Month(2025, 9): 4.3, Month(2025, 10): None, Month(2025, 11): 4.0,
            Month(2026, 9): 4.5, Month(2026, 10): 4.4,
        }))
        nsa = series(Adjustment.NSA)

        october = naive(nsa, values, Month(2026, 10))
        self.assertEqual((october.value, october.stretch), (4.3, (Month(2024, 9), Month(2024, 10))))

        november = naive(nsa, values, Month(2026, 11))
        self.assertEqual((november.value, november.period), (4.3, Month(2026, 10)))
        self.assertEqual((november.stretch, november.seasonal_year), ((Month(2024, 10), Month(2024, 11)), 2024))

        backtest = naive(nsa, values, Month(2025, 11))
        self.assertEqual((backtest.value, backtest.period), (4.0, Month(2025, 9)))
        self.assertEqual(backtest.stretch, (Month(2024, 9), Month(2024, 11)))

    def test_a_cancelled_period_needs_no_special_case(self):
        values = {Month(2025, 9): 4.3, Month(2025, 10): 4.1, Month(2025, 11): 4.0, Month(2026, 9): 4.5}
        n = naive(series(Adjustment.NSA), values, Month(2026, 11))
        self.assertEqual((n.value, n.period, n.stretch), (4.2, Month(2026, 9), (Month(2025, 9), Month(2025, 11))))

    def test_weekly_year_back_is_364_days(self):
        values = {
            Week(date(2025, 11, 29)): 5000.0, Week(date(2025, 12, 6)): 5600.0,
            Week(date(2026, 11, 28)): 5100.0,
        }
        n = naive(series(Adjustment.NSA, Cadence.WEEKLY, 0), values, Week(date(2026, 12, 5)))
        self.assertEqual(n.value, 5700.0)
        self.assertEqual(n.stretch, (Week(date(2025, 11, 29)), Week(date(2025, 12, 6))))

    def test_iso_week_53_has_a_year_back_match(self):
        self.assertEqual(Week(date(2027, 1, 2)).back(), Week(date(2026, 1, 3)))

    def test_three_year_fallback_then_no_naive(self):
        nsa = series(Adjustment.NSA)
        values = {
            Month(2023, 9): 4.0, Month(2023, 10): 3.7,
            Month(2024, 9): 4.1, Month(2025, 10): 4.4,
            Month(2026, 9): 4.6,
        }
        n = naive(nsa, values, Month(2026, 10))
        self.assertEqual((n.value, n.seasonal_year), (4.3, 2023))

        del values[Month(2023, 10)]
        values |= {Month(2022, 9): 4.0, Month(2022, 10): 3.7}
        self.assertIsNone(naive(nsa, values, Month(2026, 10)))


class EligibilityTest(unittest.TestCase):
    def test_sa_needs_37_printed_periods_for_36_with_a_naive(self):
        sa = series(Adjustment.SA)
        periods = months(Month(2023, 1), 37)
        history = prints({p: 4.0 + i / 10 for i, p in enumerate(periods[:36])})
        with self.assertRaisesRegex(Ineligible, "^35 of 36 printed periods with a Naive$"):
            baselines(sa, history, periods[36])
        self.assertFalse(eligible(sa, history, periods[36]))

        history += prints({periods[36]: 7.6})
        self.assertTrue(eligible(sa, history, periods[36].next()))

    def test_nsa_first_naive_needs_a_year_back_from_its_period_l(self):
        nsa = series(Adjustment.NSA)
        periods = months(Month(2022, 1), 50)
        history = prints({p: 4.0 for p in periods[:49]})
        self.assertTrue(eligible(nsa, history, periods[49]))
        with self.assertRaisesRegex(Ineligible, "^35 of 36 printed periods with a Naive$"):
            baselines(nsa, history[:48], periods[48])

    def test_no_naive_for_the_target_makes_it_ineligible(self):
        nsa = series(Adjustment.NSA)
        periods = months(Month(2020, 1), 82)
        missing = {Month(y, 11) for y in (2023, 2024, 2025)}
        history = prints({p: 4.0 for p in periods if p not in missing})
        with self.assertRaisesRegex(Ineligible, "no Naive for 2026-11"):
            baselines(nsa, history, Month(2026, 11))

    def test_a_discontinued_series_is_ineligible(self):
        notice = "https://www.bls.gov/lau/notices/discontinued.htm"
        sa = series(Adjustment.SA)
        periods = months(Month(2023, 1), 38)
        history = prints({p: 4.0 + i / 10 for i, p in enumerate(periods[:37])})
        self.assertTrue(eligible(sa, history, periods[37]))
        gone = replace(sa, discontinued=notice)
        self.assertFalse(eligible(gone, history, periods[37]))
        with self.assertRaisesRegex(Ineligible, f"^{re.escape(f'discontinued ({notice})')}$"):
            baselines(gone, history, periods[37])


class SpreadAndScaleTest(unittest.TestCase):
    def test_spread_is_naive_plus_the_inclusive_deciles(self):
        window = [i / 10 for i in range(-10, 26)]
        f = spread(10.0, window)
        self.assertAlmostEqual(f.low, 9.35)
        self.assertEqual(f.median, 10.0)
        self.assertAlmostEqual(f.high, 12.15)

    def test_spread_clamps_the_side_nearer_zero_to_the_median(self):
        positive = spread(10.0, [0.1 * (i % 5 + 1) for i in range(36)])
        self.assertEqual(positive.low, positive.median)
        self.assertGreater(positive.high, positive.median)
        negative = spread(10.0, [-0.1 * (i % 5 + 1) for i in range(36)])
        self.assertEqual(negative.high, negative.median)
        self.assertLess(negative.low, negative.median)

    def test_scale_floor_is_one_unit_of_published_precision(self):
        self.assertEqual(scale([0.0] * 36, 1), 0.1)
        self.assertEqual(scale([0.0] * 36, 3), 0.001)
        self.assertEqual(scale([0.0] * 36, 0), 1.0)
        self.assertAlmostEqual(scale([0.2, -0.4] * 18, 1), 0.3)

    def test_window_is_the_36_most_recent_printed_periods_reaching_past_a_void(self):
        periods = months(Month(2020, 1), 41)
        values = {p: [0.0, 10.0][i % 2] if i <= 3 else round(10 + 0.1 * (i - 3), 1) for i, p in enumerate(periods)}
        values[periods[20]] = None
        b = baselines(series(Adjustment.SA), prints(values), periods[-1].next())
        self.assertEqual(b.naive.value, 13.7)
        self.assertAlmostEqual(b.scale, 3.7 / 36)
        self.assertEqual(b.spread.low, 13.7)
        self.assertAlmostEqual(b.spread.high, 13.8)


class FloorTest(unittest.TestCase):
    """Series that count or price something never have a negative Naive or Spread bound, unless their source opts out."""

    PERMITS = replace(series(Adjustment.NSA, decimals=0), source="census_permits", unit="housing units permitted")

    def san_francisco(self):
        """Every month prints 100 except Oct 2023, Oct 2025 (204), Nov 2023, Nov 2025 (97) and Oct 2024, Oct 2026 (0).
        Nov 2024's Naive in the backtest is 0 + 97 - 204 = -107, and so is the target Nov 2026's."""
        values = {p: 100 for p in months(Month(2022, 1), 58)}
        values.update({Month(2023, 10): 204, Month(2023, 11): 97, Month(2024, 10): 0,
                       Month(2025, 10): 204, Month(2025, 11): 97, Month(2026, 10): 0})
        return values

    def test_every_source_the_game_ships_counts_something_that_cannot_be_negative(self):
        for name in ("bls_ces", "bls_laus", "census_permits", "dol_claims", "eia"):
            with self.subTest(name):
                self.assertIn(name, sources.SOURCES)
                self.assertTrue(sources.non_negative(name))

    def test_san_francisco_county_naive_is_floored_at_0(self):
        values = {Month(2025, 10): 204, Month(2025, 11): 97, Month(2026, 10): 0}
        n = naive(self.PERMITS, values, Month(2026, 11))
        self.assertEqual((n.value, n.period, n.stretch), (0, Month(2026, 10), (Month(2025, 10), Month(2025, 11))))

    def test_a_series_that_opts_out_keeps_its_negative_naive(self):
        values = {Month(2025, 10): 204, Month(2025, 11): 97, Month(2026, 10): 0}
        with mock.patch.dict(sources.SOURCES, {"census_permits": SimpleNamespace(NON_NEGATIVE=False)}):
            self.assertEqual(naive(self.PERMITS, values, Month(2026, 11)).value, -107)

    def test_spread_low_is_clamped_to_0_and_scale_comes_from_the_floored_misses(self):
        history = prints(self.san_francisco())
        b = baselines(self.PERMITS, history, Month(2026, 11))
        self.assertEqual(b.naive.value, 0)
        self.assertEqual((b.spread.low, b.spread.median, b.spread.high), (0, 0, 1.5))
        self.assertEqual(b.scale, 1035 / 36)

    def test_an_opted_out_series_keeps_a_negative_spread_and_the_unfloored_scale(self):
        history = prints(self.san_francisco())
        with mock.patch.dict(sources.SOURCES, {"census_permits": SimpleNamespace(NON_NEGATIVE=False)}):
            b = baselines(self.PERMITS, history, Month(2026, 11))
        self.assertEqual(b.naive.value, -107)
        self.assertEqual((b.spread.low, b.spread.median, b.spread.high), (-162, -107, -105.5))
        self.assertEqual(b.scale, 1142 / 36)

    def test_a_source_that_is_not_registered_is_refused_the_same_way_by_every_fact_about_it(self):
        self.assertNotIn("nowhere", sources.SOURCES)
        messages = []
        for ask in (sources.non_negative, sources.source_name, sources.source_label):
            with self.assertRaises(sources.UnknownSource) as caught:
                ask("nowhere")
            messages.append(str(caught.exception))
        self.assertEqual(len(set(messages)), 1)
        self.assertIn("nowhere", messages[0])
        self.assertIn("eia", messages[0], "it names the sources that are registered")
        with self.assertRaises(sources.UnknownSource):
            baselines(replace(self.PERMITS, source="nowhere"), prints(self.san_francisco()), Month(2026, 11))


if __name__ == "__main__":
    unittest.main()
