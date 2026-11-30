"""Registry of game sources, discovered automatically.

To add a source, drop a module in this package that exports NAME, SERIES, schedule(), fetch_latest()
and backfill(). The module name is the source name, and every Series in SERIES names it as its
source. Modules whose names start with "_" are shared helpers and are not sources. NAME is how a
Release of the source reads to a Player, and the packet carries it.

A module may set NON_NEGATIVE = False when its Series can go negative. Without it, the source's
Series count or price something that cannot be negative, and Naive and Spread never go below 0.
The packet carries the flag as `series.non_negative`, and the browser reads no list of its own.
"""

from __future__ import annotations

import importlib
import pkgutil
from types import ModuleType

from ..model import Series

EXPORTS = ("NAME", "SERIES", "schedule", "fetch_latest", "backfill")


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


def non_negative(source: str) -> bool:
    """Whether a source's Series can't go negative. An unregistered source gets the default, True."""
    return getattr(SOURCES.get(source), "NON_NEGATIVE", True)


def source_name(source: str) -> str:
    return SOURCES[source].NAME
