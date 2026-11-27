"""Registry of game sources, discovered automatically.

To add a source, drop a module in this package that exports SERIES, schedule(), fetch_latest()
and backfill(). The module name is the source name, and every Series in SERIES names it as its
source. Modules whose names start with "_" are shared helpers and are not sources.
"""

from __future__ import annotations

import importlib
import pkgutil
from types import ModuleType

from ..model import Series

EXPORTS = ("SERIES", "schedule", "fetch_latest", "backfill")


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
