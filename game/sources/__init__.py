"""Registry of game sources, discovered automatically.

To add a source, drop a module in this package that exports NAME, LABEL, SERIES, schedule(),
fetch_latest() and backfill(). The module name is the source name, and every Series in SERIES names
it as its source. Modules whose names start with "_" are shared helpers and are not sources. NAME is
how a Release of the source reads to a Player, and LABEL is what a Series of it measures ("Regular
gasoline price"); the packet carries both as `series.source_name` and `series.label`, and neither
the browser nor the feeds keep a list of their own.

A module may set NON_NEGATIVE = False when its Series can go negative. Without it, the source's
Series count or price something that cannot be negative, and Naive and Spread never go below 0.
The packet carries the flag as `series.non_negative`, and the browser reads no list of its own.
"""

from __future__ import annotations

import importlib
import pkgutil
from types import ModuleType

from ..model import Series

EXPORTS = ("NAME", "LABEL", "SERIES", "schedule", "fetch_latest", "backfill")


def _discover() -> dict[str, ModuleType]:
    found = {}
    for m in pkgutil.iter_modules(__path__):
        if m.name.startswith("_"):
            continue
        mod = importlib.import_module(f"{__name__}.{m.name}")
        missing = [name for name in EXPORTS if not hasattr(mod, name)]
        if missing:
            raise RuntimeError(f"game source {m.name} does not export {', '.join(missing)}")
        found[m.name] = mod
    return found


def _series(sources: dict[str, ModuleType]) -> dict[str, Series]:
    by_id: dict[str, Series] = {}
    for name, mod in sources.items():
        for s in mod.SERIES:
            if s.source != name:
                raise RuntimeError(f"Series {s.id} in source {name} names source {s.source}")
            if s.id in by_id:
                raise RuntimeError(f"duplicate Series id {s.id}")
            by_id[s.id] = s
    return by_id


SOURCES = _discover()
SERIES = _series(SOURCES)


class UnknownSource(LookupError):
    pass


def _source(source: str) -> ModuleType:
    """The one lookup behind every per-source fact, so a source that is not registered fails all of them alike."""
    try:
        return SOURCES[source]
    except KeyError:
        raise UnknownSource(
            f"source {source!r} is not registered (registered: {', '.join(sorted(SOURCES))}); add game/sources/{source}.py"
        ) from None


def non_negative(source: str) -> bool:
    """Whether a source's Series can't go negative: true unless its module sets NON_NEGATIVE = False."""
    return getattr(_source(source), "NON_NEGATIVE", True)


def source_name(source: str) -> str:
    return _source(source).NAME


def source_label(source: str) -> str:
    return _source(source).LABEL
