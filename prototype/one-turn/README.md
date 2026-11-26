# PROTOTYPE: one Turn on the map (throwaway)

Answers [Prototype: one turn on the map](https://github.com/fnefh/us-game/issues/10): how should a Turn look and feel on the usaciv map? This branch is never merged. It keeps the evidence; the verdict lives on the issue.

```sh
sh prototype/one-turn/run.sh        # → http://localhost:8810/?variant=A   (B, C)
```

`run.sh` downloads usaciv (MIT) once into `.usaciv/`, copies its `web/` to `.site/`, links this folder's `web/js/ext/predict` and `web/data/game` into it, adds `./predict/index.js` to the extension list, and serves it. Python 3 and curl are all it needs.

## What to look at

The white bar under the top bar is prototype chrome. ◀ ▶ (or ← →) switch variants. The **sim clock** walks Thu (Turn open) → Mon 00:00 ET (Lock) → Tue ⛽ gas → Wed 💼 metro LAUS → Thu 📨 claims. Forecasts persist across variants. Reload to start over.

| | Variant | Where | Input | After Lock |
|---|---|---|---|---|
| A | Ledger | left dock, checklist grouped by Release | typed low / median / high, "= Naive" / "= Spread" buttons, explicit Save | rows turn into result lines; League tab |
| B | Board | no dock: markers on the map, chip strip, popover pinned to the place | press on a number line = median, pull sideways = range; saves on release | markers become Prints; League pops over |
| C | Turn sheet | right dock, one Question per screen | click the chart's next-period slot, drag the fan's edges; Baselines hidden until ticked | becomes a "Release week" timeline with a Turn summary and the League |

Shared by all three: Turn packet (`web/data/game/turns/2026-W49/packet.json`, the file Agents read too), the stubbed Worker API (`PUT` returns a sha256 receipt; rejected after Lock), no crowd view before Lock, the map impact (the Print lands as a pill on the city or state, with a "+N pts" pop for 4.5 s), the **My record** lens (lens picker → Game), and the League with All / Humans / Agents filters.

## Fake data

`make_packet.py` writes the packet and `PROTOTYPE-sim.json` (Prints, other Players' Forecasts, a prior League). Levels are plausible, numbers are invented. Naive, Spread and `scale` follow the rules in [Forecast format and scoring rule](https://github.com/fnefh/us-game/issues/5). Ten Questions from three Releases (3 gas / 4 metro LAUS / 3 state claims) follow [Turn structure](https://github.com/fnefh/us-game/issues/7).

## Found while building (independent of which variant wins)

1. `app.loadData(name)` only takes `[a-z0-9_-]+`, so `data/game/turns/<turn>/packet.json` has to be fetched directly, or `loadData` has to accept paths.
2. The lens dock builds a private id → lens map at startup. A lens added later shows in the picker but picks as "no lens". The prototype intercepts the click; v0 needs a small `app.registerLens()` in the fork.
3. usaciv's top bar already reads "Turn 2024 · ACS …", using its own sense of "turn" (the data year). That clashes with the game's **Turn**.
4. [Forecast format and scoring rule](https://github.com/fnefh/us-game/issues/5)'s Naive for non-SA Series ("plus last year's change for the same period") has no value for October metro LAUS: October 2025 was never printed (2025 lapse, footnote X). The prototype falls back to two years back.
5. A caught Print can still lose points: if Naive is exact, any range costs its width (Columbus: median exact, range caught, −24). "caught it … → −24 points" reads oddly.
6. An axis or chart scaled to include the Print would leak it before the Release, so input widgets have to fix their domain from history and Baselines.
7. A metro footprint is a handful of hexes, while a state Question paints a whole state. With 10 Questions a week, My record is sparse and dominated by states.
