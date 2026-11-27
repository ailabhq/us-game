"""The seeded draw of a Turn's 10-Question slate, per #7 points 5 and 6 and #24 items 7 to 9.

Anyone can rerun the draw from the packet's seed and Releases and the populations in
web/data/game/series.json.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass

from .model import Release, Series

SLATE = 10
MAX_RELEASES = 5
MAX_FEATURED = 2


class Refused(Exception):
    pass


@dataclass(frozen=True)
class Pool:
    """One Release due in the Turn's week and the Series it can be asked about."""

    release: Release
    eligible: tuple[Series, ...]


@dataclass(frozen=True)
class Pick:
    release: Release
    series: Series


@dataclass(frozen=True)
class Swap:
    featured: str
    replaces: str


@dataclass(frozen=True)
class Slate:
    seed: str
    pools: tuple[Pool, ...]
    quotas: tuple[int, ...]
    picks: tuple[Pick, ...]
    swaps: tuple[Swap, ...]


def seed(turn: str) -> str:
    return hashlib.sha256(f"us-game/{turn}".encode()).hexdigest()


def uniform(seed_hex: str, name: str) -> float:
    return int(hashlib.sha256((seed_hex + name).encode()).hexdigest()[:13], 16) / 16**13


def key(seed_hex: str, s: Series) -> float:
    """Efraimidis-Spirakis key: the highest keys win a weighted sample without replacement."""
    return uniform(seed_hex, s.id) ** (1 / s.population)


def quotas(sizes: list[int]) -> list[int]:
    """Questions per Release, in Release order. Each gets 10 // k and the earliest one more each
    until the slate holds 10. A Release with fewer Series than its share gives the rest to the
    others, earliest first."""
    k = len(sizes)
    got = [min(SLATE // k + (i < SLATE % k), n) for i, n in enumerate(sizes)]
    left = SLATE - sum(got)
    while left and any(g < n for g, n in zip(got, sizes)):
        for i, n in enumerate(sizes):
            if left and got[i] < n:
                got[i] += 1
                left -= 1
    return got


def draw(turn: str, pools: list[Pool], featured: list[str]) -> Slate:
    """Series with population 0 are not on the map and are never drawn. With more than 5 Releases,
    the 5 whose ids get the highest uniform draw from the seed stay."""
    s = seed(turn)
    pools = [Pool(p.release, tuple(x for x in p.eligible if x.population > 0)) for p in pools]
    pools = [p for p in pools if p.eligible]
    if len(pools) > MAX_RELEASES:
        pools = sorted(pools, key=lambda p: uniform(s, p.release.id), reverse=True)[:MAX_RELEASES]
    pools.sort(key=lambda p: (p.release.at, p.release.id))
    shares = quotas([len(p.eligible) for p in pools]) if pools else []
    ranked = [sorted(p.eligible, key=lambda x: (-key(s, x), x.id)) for p in pools]
    chosen = [r[:n] for r, n in zip(ranked, shares)]
    swaps = _swap(pools, chosen, featured)
    picks = tuple(Pick(p.release, x) for p, c in zip(pools, chosen) for x in c)
    return Slate(s, tuple(pools), tuple(shares), picks, swaps)


def _swap(pools: list[Pool], chosen: list[list[Series]], featured: list[str]) -> tuple[Swap, ...]:
    """Each featured Series replaces the drawn Series with the lowest key in its own Release."""
    if len(featured) > MAX_FEATURED:
        raise Refused(f"{len(featured)} featured Series; a Turn swaps at most {MAX_FEATURED}")
    if len(set(featured)) != len(featured):
        raise Refused("a featured Series is listed twice")
    swaps = []
    for fid in featured:
        at = next((i for i, p in enumerate(pools) if any(x.id == fid for x in p.eligible)), None)
        if at is None:
            raise Refused(f"featured {fid} is not an eligible Series of a Release this Turn asks")
        if any(x.id == fid for x in chosen[at]):
            raise Refused(f"featured {fid} is already drawn")
        out = [x for x in chosen[at] if x.id not in featured]
        if not out:
            raise Refused(f"featured {fid}: no drawn Question of {pools[at].release.id} is left to swap")
        gone = out[-1]
        chosen[at] = [next(x for x in pools[at].eligible if x.id == fid) if x == gone else x for x in chosen[at]]
        swaps.append(Swap(fid, gone.id))
    return tuple(swaps)
