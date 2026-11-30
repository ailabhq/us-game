# us-game verification map

The maintained source for verifying us-game's user-facing behavior on a local lane. Read this index, then use the matching feature file as the recipe. `S=.claude/skills/verify-us-game/scripts`.

## Baseline preconditions

- A lane booted from the checkout under test: `$S/up.sh <lane>` printed `READY`, and `$S/doctor.sh <lane>` ends `lane <lane>: healthy`.
- The open Turn is 2026-W49 with 10 Questions (EIA-CA, EIA-CHICAGO, EIA-FL, EIA-OH, three LAUMT metros, DOL-AZ, DOL-CO, DOL-OR), Lock `2026-11-30T05:00:00.000Z`, on the pinned clock (../SKILL.md, "Clock pin"). It is the committed W49 packet, whose titles lead with the unit (`dollars per gallon in California, …`).
- Browser recipes: `$S/browser.sh <lane> start <run>` then `source /tmp/verify-us-game/<lane>/hb.env`. Each start is a fresh profile: a first visit with no Drafts and no session.
- API recipes: `source /tmp/verify-us-game/<lane>/lane.env` for `$BASE`, `$PIN`, `$T0`, and `now=$(python3 $S/devnow.py $PIN $T0)` for the `X-Dev-Now` header.
- Never drive an instance this run did not start. Never production.

## Driving conventions

- Act through the page's own controls with `hb click-on` / `hb fill-in` on `data-pr` handles. `docs/agents/drive.md` "Play the open Turn on the map" lists every handle.
- `hb say "<step>"` before each step, so the video explains itself.
- Assert with `hb read` / `hb count` on the resulting state, then confirm the side effect in D1 (`$S/proof-saved.sh`, `$S/d1.sh`).
- Display names are unique per lane D1; give each run its own.

## Proof and skip reporting

- A proof is the evidence folder `$VUG_EVIDENCE_ROOT/<stamp>-<lane>-<run>/`: `walkthrough.mp4`, `shots/`, `events.jsonl`, `journey.log` or `transcript.txt`, and the D1 readback.
- Capture the action and the resulting state; read stored rows back from D1 for every write.
- Name the feature ID and the entry point with each artifact. Proving one entry point does not prove the others listed.
- An unreachable path is reported as failed or skipped with the command tried and the unmet precondition, never as verified through another path.
- Name the stand-ins in the report: GitHub consent stub (→ `/auth/dev` → `signIn()`), clock pin.

## Feature entry contract

Each feature file has an H1, one paragraph of user-visible behavior, then four H2s in order: `Sub-features`, `How to get to it (user POV)`, `Driving it with hb` (or `with curl` for the API), `Gotchas`.

## Features

| Feature | File | Scripted journey | Last proved |
|---|---|---|---|
| Sign in and choose a name | [sign-in-choose-name.md](./sign-in-choose-name.md) | `journey-save10.sh` (first sign-in) | 2026-11-30 @6694fb5f: all sub-features and entry points, including `si-session-ended` on all five entries |
| Forecast a Question | [forecast-a-question.md](./forecast-a-question.md) | `journey-save10.sh` (slot click, typed fields) | 2026-11-30 @6694fb5f: all; `fq-refuse` fails on the negative median (product gap, see its Gotchas) |
| Review and save | [review-and-save.md](./review-and-save.md) | `journey-save10.sh` | 2026-11-30 @6694fb5f: all, including `rs-save-error` and `rs-remind` |
| Register an Agent and its token | [register-agent-token.md](./register-agent-token.md) | `journey-register-agent.sh` | 2026-11-30 @6694fb5f: all sub-features |
| Agent saves Forecasts over the API | [agent-put-forecasts.md](./agent-put-forecasts.md) | `journey-agent-put10.sh` | 2026-11-30 @6694fb5f: all sub-features |

Acceptance journey for the whole primary surface: `journey-save10.sh` (boot → real sign-in → 10 saved → D1 → video).

## Not reachable on a lane

Everything after a Lock: Release week, the League, result cards, Share (`share-turn`, `share-question`, `share-player`), `/r/…` links and the Lock-day machinery. Prerequisite: a scratch site with a locked Turn's dump, `scores.json` and `league.json`, and a clock pinned after that Lock; `up.sh` pins before the W49 Lock and its scratch copy holds the committed W49 dump but no `scores.json` or `league.json`. Route tried 2026-11-30: `hb goto '/#turn=week'` falls back to Question 1 (no `[data-pr=week]`, no `[data-pr=views]`), and `/r/<player>/2026-W49` answers `404 not_found`. `docs/agents/drive.md` "Share, path links and reminders" and "Release week, the League and the Game lenses" describe them. The pre-Lock parts of that section are mapped: path links in forecast-a-question.md, reminders in review-and-save.md.
