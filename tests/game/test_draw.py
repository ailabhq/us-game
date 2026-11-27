"""The seeded draw, per #7 points 5 and 6 and #24 items 7 to 9."""

import hashlib
import unittest
from datetime import UTC, date, datetime, time, timedelta

from game import draw
from game.ledger import Ledger, path_for
from game.model import Adjustment, Cadence, Place, Print, Release, Series, Week
from tests.game.test_turns import GAS, W49_LOCK, TurnCase, gas_series

MONDAY = datetime(2026, 12, 7, 5, tzinfo=UTC)


def series(sid, population=1_000_000):
    return Series(sid, "test", Place("state", sid, sid, "OH"), "dollars", 3, Adjustment.NSA, Cadence.WEEKLY,
                  population, week_ends="Monday")


def pool(n, day, size=19, population=1_000_000):
    ids = tuple(f"R{n}-S{i:02d}" for i in range(size))
    release = Release(f"r{n}", MONDAY + timedelta(days=day, hours=n), Week(date(2026, 12, 7)), ids)
    return draw.Pool(release, tuple(series(sid, population) for sid in ids))


def counts(slate):
    return [sum(p.release == pl.release for p in slate.picks) for pl in slate.pools]


class SeedTest(unittest.TestCase):
    def test_the_seed_is_the_sha256_of_the_turn_id(self):
        self.assertEqual(draw.seed("2026-W50"), hashlib.sha256(b"us-game/2026-W50").hexdigest())

    def test_the_same_seed_gives_the_same_slate(self):
        pools = [pool(1, 1), pool(2, 3)]
        first = draw.draw("2026-W50", pools, [])
        self.assertEqual(first, draw.draw("2026-W50", list(reversed(pools)), []))
        self.assertNotEqual(first.picks, draw.draw("2026-W51", pools, []).picks)

    def test_the_key_follows_efraimidis_spirakis(self):
        s = series("EIA-CA", 39_355_309)
        u = int(hashlib.sha256((draw.seed("2026-W50") + "EIA-CA").encode()).hexdigest()[:13], 16) / 16**13
        self.assertEqual(draw.key(draw.seed("2026-W50"), s), u ** (1 / 39_355_309))

    def test_population_weights_the_draw(self):
        big = draw.Pool(pool(1, 1).release, (series("BIG", 10_000_000),) + tuple(series(f"S{i}", 1000) for i in range(30)))
        drawn = sum(any(p.series.id == "BIG" for p in draw.draw(f"2026-W{w:02d}", [big], []).picks) for w in range(1, 41))
        self.assertEqual(drawn, 40)


class SplitTest(unittest.TestCase):
    def test_one_release_takes_all_10(self):
        self.assertEqual(counts(draw.draw("2026-W50", [pool(1, 1)], [])), [10])

    def test_two_releases_split_5_5(self):
        self.assertEqual(counts(draw.draw("2026-W50", [pool(1, 1), pool(2, 3)], [])), [5, 5])

    def test_three_releases_split_4_3_3_with_the_earliest_taking_the_extra(self):
        slate = draw.draw("2026-W50", [pool(3, 4), pool(1, 1), pool(2, 2)], [])
        self.assertEqual([p.release.id for p in slate.pools], ["r1", "r2", "r3"])
        self.assertEqual(counts(slate), [4, 3, 3])

    def test_four_releases_split_3_3_2_2(self):
        self.assertEqual(counts(draw.draw("2026-W50", [pool(n, n) for n in range(1, 5)], [])), [3, 3, 2, 2])

    def test_more_than_5_releases_keep_5_by_the_seed(self):
        pools = [pool(n, n % 5) for n in range(1, 8)]
        slate = draw.draw("2026-W50", pools, [])
        self.assertEqual(counts(slate), [2, 2, 2, 2, 2])
        u = {p.release.id: draw.uniform(slate.seed, p.release.id) for p in pools}
        kept = {p.release.id for p in slate.pools}
        self.assertEqual(kept, set(sorted(u, key=u.get, reverse=True)[:5]))
        self.assertEqual(slate, draw.draw("2026-W50", list(reversed(pools)), []))

    def test_a_small_release_gives_its_spare_questions_to_the_others(self):
        self.assertEqual(draw.quotas([1, 19, 19]), [1, 5, 4])
        self.assertEqual(draw.quotas([2, 3]), [2, 3])

    def test_no_release_gives_an_empty_slate(self):
        self.assertEqual(draw.draw("2026-W50", [], []).picks, ())


class EligibilityTest(unittest.TestCase):
    def test_population_0_is_never_drawn(self):
        p = pool(1, 1, size=12)
        zero = draw.Pool(p.release, p.eligible[:3] + tuple(series(f"ZERO{i}", 0) for i in range(9)))
        slate = draw.draw("2026-W50", [zero], [])
        self.assertEqual({x.series.id for x in slate.picks}, {s.id for s in p.eligible[:3]})
        self.assertNotIn("ZERO0", {s.id for s in slate.pools[0].eligible})

    def test_a_release_with_only_population_0_drops_out(self):
        zero = draw.Pool(pool(2, 2).release, (series("ZERO", 0),))
        self.assertEqual(counts(draw.draw("2026-W50", [pool(1, 1), zero], [])), [10])


class IneligibleTest(TurnCase):
    def test_an_ineligible_series_is_never_drawn(self):
        self.gas["GAS-A"] = gas_series("GAS-A", discontinued="replaced by GAS-Z")
        self.sources["gas"].SERIES = tuple(self.gas.values())
        path_for(self.ledger, "GAS-B").unlink()
        short = Ledger(self.gas["GAS-C"])
        for i in range(30):
            w = Week(date(2026, 5, 4) + timedelta(weeks=i))
            short.record(Print("GAS-C", w, 3.0, None, "r", datetime.combine(w.ending, time(15), UTC)))
        short.save(path_for(self.ledger, "GAS-C"))
        p = self.open("2026-W50", W49_LOCK)
        self.assertEqual(p["releases"][0]["eligible"], [sid for sid in GAS if sid not in {"GAS-A", "GAS-B", "GAS-C"}])
        self.assertFalse({"GAS-A", "GAS-B", "GAS-C"} & {q["series"]["id"] for q in p["questions"]})


class FeaturedTest(unittest.TestCase):
    def setUp(self):
        self.pools = [pool(1, 1), pool(2, 3)]
        self.slate = draw.draw("2026-W50", self.pools, [])
        drawn = {p.series.id for p in self.slate.picks}
        self.spare = [s.id for p in self.pools for s in p.eligible if s.id not in drawn]

    def test_two_featured_series_replace_the_lowest_keyed_draws_of_their_releases(self):
        featured = [self.spare[0], self.spare[-1]]
        swapped = draw.draw("2026-W50", self.pools, featured)
        before = [p.series.id for p in self.slate.picks]
        after = [p.series.id for p in swapped.picks]
        self.assertEqual(set(after) - set(before), set(featured))
        replaced = set(before) - set(after)
        self.assertEqual(replaced, {before[4], before[9]})
        self.assertEqual([(s.featured, s.replaces) for s in swapped.swaps], [(featured[0], before[4]), (featured[1], before[9])])
        self.assertEqual(counts(swapped), [5, 5])

    def test_a_third_featured_series_is_refused(self):
        with self.assertRaisesRegex(draw.Refused, "3 featured Series; a Turn swaps at most 2"):
            draw.draw("2026-W50", self.pools, self.spare[:3])

    def test_a_featured_series_must_be_eligible_this_turn(self):
        with self.assertRaisesRegex(draw.Refused, "EIA-XX is not an eligible Series"):
            draw.draw("2026-W50", self.pools, ["EIA-XX"])

    def test_a_featured_series_already_drawn_is_refused(self):
        with self.assertRaisesRegex(draw.Refused, "already drawn"):
            draw.draw("2026-W50", self.pools, [self.slate.picks[0].series.id])


if __name__ == "__main__":
    unittest.main()
