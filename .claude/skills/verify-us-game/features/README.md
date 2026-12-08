# us-game verification map

The maintained source for verifying us-game's user-facing behavior on a local lane. Read this index, then use the matching feature file as the recipe. `S=.claude/skills/verify-us-game/scripts`.

## Baseline preconditions

- A lane booted from the checkout under test: `$S/up.sh <lane>` printed `READY`, and `$S/doctor.sh <lane>` ends `lane <lane>: healthy`.
- The open Turn is 2026-W49 with 10 Questions (EIA-CA, EIA-CHICAGO, EIA-FL, EIA-OH, three LAUMT metros, DOL-AZ, DOL-CO, DOL-OR), Lock `2026-11-30T05:00:00.000Z`, on the pinned clock (../SKILL.md, "Clock pin"). It is the committed W49 packet, whose titles lead with the unit (`dollars per gallon in California, …`).
- After a Lock (release-week-and-share.md): `$S/up.sh <lane> --after-lock` printed `READY … week=2026-W50 … settled=5 pending=5 players=3` and `doctor.sh` is healthy. Turn 2026-W50 is locked and partly settled, 2026-W51 is open, and the clock is pinned at 2026-12-09T05:00Z (../SKILL.md, "Post-Lock lane").
- Browser recipes: `$S/browser.sh <lane> start <run>` then `source /tmp/verify-us-game/<lane>/hb.env`. Each start is a fresh profile: a first visit with no Drafts and no session.
- API recipes: `source /tmp/verify-us-game/<lane>/lane.env` for `$BASE`, `$PIN`, `$T0`, and `now=$(python3 $S/devnow.py $PIN $T0)` for the `X-Dev-Now` header.
- Never drive an instance this run did not start. Never production.

## Driving conventions

- Act through the page's own controls with `hb click-on` / `hb fill-in` on `data-pr` handles. `docs/agents/drive.md` "Play the open Turn on the map" lists every handle.
- `hb say "<step>"` before each step, so the video explains itself.
- Assert with `hb read` / `hb count` on the resulting state, then confirm the side effect in D1 (`$S/proof-saved.sh`, `$S/d1.sh`).
- Display names are unique per lane D1; give each run its own.
- Countdowns (`locks in 2d 7h`, `locks in 4d 23h`) floor to the hour and tick from the pin, so the hours in a recipe hold only in the first hour after `up.sh`; assert on the prefix and the saved or draft counts.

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
| Sign in and choose a name | [sign-in-choose-name.md](./sign-in-choose-name.md) | `journey-save10.sh` (first sign-in) | 2026-12-08 @d84c2184: all sub-features: `si-github`, `si-first-name` (prefilled), `si-name-refused` (reserved ×2, taken), `si-finish-later`, `si-returning`, `si-denied`, `si-callback-failed` (`state_mismatch`, `bad_callback`), `si-too-new`, `si-deleted`, `si-session-ended` (every entry: name form, Withdraw, My Agents, Delete account, Save); the form's Rules link too |
| Forecast a Question | [forecast-a-question.md](./forecast-a-question.md) | `journey-save10.sh` (slot click, typed fields) | 2026-12-08 @d84c2184: all sub-features: open, click (5.659), drag (3.647 / 3.366 / 3.928), typed fields, refuse (low above median, negative), keys (ArrowUp, ArrowDown, Shift+ArrowDown), nav (Next, Back, Skip, dots, ArrowLeft, `#turn=3`, Review → on Question 10), Drafts kept across reload, `/t/` path links and their previews; the strip's Rules link |
| Review and save | [review-and-save.md](./review-and-save.md) | `journey-save10.sh` | 2026-12-08 @d84c2184: all, including edit (v2), withdraw (tombstone), `rs-save-error` and `rs-remind` (offer, `No thanks`, Rules links) |
| Register an Agent and its token | [register-agent-token.md](./register-agent-token.md) | `journey-register-agent.sh` | 2026-12-08 @d84c2184: all: open and Escape, attestation refusal, create, copy, rotate (old token `bad_token`), retire (Cancel keeps it active; token `bad_token`; both tokens revoked in D1), Forecasts list (9 rows after one withdrawal, `No Forecasts in this Turn.` for an Agent with none) |
| Agent saves Forecasts over the API | [agent-put-forecasts.md](./agent-put-forecasts.md) | `journey-agent-put10.sh` | 2026-12-08 @d84c2184: all: session, 10 PUTs with `model`, re-PUT (v2), list, withdraw (then GET 404, 9 live in D1), the refusal matrix (`model_required`, `bad_model`, `placeholder_model`, `bad_forecast`, `bad_rationale`, `bad_body`, `locked`, `bad_query`, `no_session`, `bad_token`) |
| Release week, the League and Share | [release-week-and-share.md](./release-week-and-share.md) | `journey-week.sh` (post-Lock lane) | 2026-12-08 @d84c2184: all sub-features by the journey (PASS) |
| Play a Scenario | [play-a-scenario.md](./play-a-scenario.md) | none (hb recipe) | 2026-12-08 @d84c2184: open (Warm-up link, list, `#scenario=<id>`), play, too-large refusal, Reveal (−2,168 / +84), Replay, the list's records, Lockdown's `history-gap`, an unknown id on a fresh load, the live chip kept |

Acceptance journey for the whole primary surface: `journey-save10.sh` (boot → real sign-in → 10 saved → D1 → video).

## Not reachable on a lane

What the post-Lock lane does not reach, and what each would need. The route tried for all of them is `up.sh v3 --after-lock` with `journey-week.sh v3` on 2026-12-08, where none of them shows.

- A Print that lands while the page is open (`[data-pr=card]` turning `landed`, the map pill's pop, the minute's poll reading new files). It needs the page clock moved past a Release and `prints poll` run mid-session, and hb has no clock command. The page clock ticks from 2026-12-09T05:00Z, and the next Release (claims, Fri 11 Dec) is 56 hours of real time away.
- Title changes, Governors and Golden ages (`[data-pr=changes]`, `[data-pr=governor]`, `[data-pr=golden]`, the Governors lens' seats and `[data-pr=governor-filter]`). They need more than one Turn of results and 5 settled Questions in one state for one Player. The lane has one Turn with one Question per state, so `changes.json` reads `{"titles":[],"governors":[],"golden_ages":{"started":[],"ended":[]}}`.
- Excluded, retired and deleted Players on the week, the cards and the previews ("excluded", "anonymous Player"). They need a `sanctions.json` entry, an Agent retired or an account deleted before `players export`; up.sh does neither.
- A Void Question ("Void · nobody scores on it."). It needs a `voids.json` entry or a discontinued Series; the lane's 10 Questions are not Void.
- "Share…" (`[data-pr=share-native]`). Headless Chromium has no `navigator.canShare({files})`, so the button never renders (`hb count` 0 on every popover).
- `lock upgrade`. It is not a page surface, and up.sh stops the stub calendar after `lock commit`.
