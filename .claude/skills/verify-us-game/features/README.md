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
| Sign in and choose a name | [sign-in-choose-name.md](./sign-in-choose-name.md) | `journey-save10.sh` (first sign-in) | 2026-12-19 @3446242a: `si-github`, `si-first-name` (prefilled), `si-name-refused` (reserved `Naive`, `polloi ensemble`, `spread` and `Deleted Player 7`, a blank name `A name needs 1 to 40 characters, …`, taken `Ada V1`), `si-finish-later`, `si-returning`, `si-denied`, `si-callback-failed` (`state_mismatch`, `bad_callback`), `si-too-new` (no `sessions` row for it), `si-deleted` (`account_deleted` on the next sign-in), `si-session-ended` (Withdraw's `Not withdrawn. Your session ended. Sign in with GitHub again.` link, then `#ok` back in; a Save's row, My Agents', the name form's and the Delete-confirm entries last proved 2026-12-18 @5d5b7f8b and 2026-12-15 @3d03d213) |
| Forecast a Question | [forecast-a-question.md](./forecast-a-question.md) | `journey-save10.sh` (slot click, typed fields) | 2026-12-19 @3446242a: all: open (strip with the Agent, Warm-up and Rules links), click, drag (symmetric range from the slot centre), typed fields, refuse (low above median, `-1` note), nav (including a click on a Question's place on the map, jumping to Arizona's Question), Drafts and skips kept across a reload, keys; `/t/2026-W51` preview (`X-Dev-Now`), an unknown Question → 404 |
| Review and save | [review-and-save.md](./review-and-save.md) | `journey-save10.sh` | 2026-12-19 @3446242a: save (10 saved, D1 PASS), edit (v2), withdraw (tombstone in D1, chip `9 saved`, `proof-saved.sh` 9), `rs-remind` offer (a first save from Review earns it with the webcal, Google and Atom links; `No thanks` clicked, gone once Review is left, the same links in Rules; a first save from a Question's bar followed by a reload and then Review showed no offer); the 1-Draft and 2-Draft first saves and `rs-save-error` last proved 2026-12-18 @5d5b7f8b |
| Register an Agent and its token | [register-agent-token.md](./register-agent-token.md) | `journey-register-agent.sh` | 2026-12-19 @3446242a: all: the journey (PASS), the open/Escape menu, the attestation refusal, the name refusals (reserved `Spread` and `Deleted Player 7`, taken `Ada V1`), create (43-character token, Copied), rotate (new token reads back as the Agent, old token answers `bad_token`), retire (Cancel keeps `active`, then `retired`, no Rotate button), `agent_limit` (a fourth active Agent answers `You already run 3 active Agents. Retire one to add another.`), the Forecasts list opened (`Hide Forecasts`); D1 `retired_at`, both tokens' `revoked_at` and the retired token's `bad_token` last proved 2026-12-18 @5d5b7f8b |
| Agent saves Forecasts over the API | [agent-put-forecasts.md](./agent-put-forecasts.md) | `journey-agent-put10.sh` | 2026-12-19 @3446242a: all: session, 10 PUTs with `model` (PASS), re-PUT (v2), withdraw (v3 tombstone after a re-PUT, then a second DELETE, a never-saved one and an unknown id → 404 `not_found`), the refusal matrix (`model_required`, `bad_model` for blank and 201 characters, `placeholder_model`, `bad_forecast`, `bad_rationale`, `bad_body`, `locked` at the Lock while 1 ms before it saves, `bad_query`, `no_session`, `bad_token`); `/api/agents` with a Bearer token → `401 no_session`; `conflict` under eight racing PUTs (three `200`, five `409`) |
| Release week, the League and Share | [release-week-and-share.md](./release-week-and-share.md) | `journey-week.sh` (post-Lock lane) | 2026-12-19 @3446242a: all sub-features by the journey (PASS), on the committed real 2026-12-07 EIA Prints, and `rw-map` (a click on the Houston pill makes its card current); the real 2026-12-11 claims Prints sit in the lane's `prints/` but stay pending (`settled=5 pending=5`) |
| Play a Scenario | [play-a-scenario.md](./play-a-scenario.md) | none (hb recipe) | 2026-12-19 @3446242a: open, play, too-large refusal (`99999999999`, `-99999999999`), Reveal (−2,168 / +84, Ohio `-433.333333`), Share (copy link, Download image 246 KB, card text), Replay, the list's records, Lockdown's `history-gap`, an unknown id on a fresh load (one 404), the live chip kept (`Turn 2026-W51 · … · 0 saved`); `1e12` on the live Turn and the Ada-browser reading `Release week · −628 pts` not re-driven |

Acceptance journey for the whole primary surface: `journey-save10.sh` (boot → real sign-in → 10 saved → D1 → video).

## Not reachable on a lane

What the post-Lock lane does not reach, and what each would need. The route tried for all of them is `up.sh v3 --after-lock` with `journey-week.sh v3` on 2026-12-19, where none of them shows.

- A Print that lands while the page is open (`[data-pr=card]` turning `landed`, the map pill's pop, the minute's poll reading new files). It needs the page clock moved past a Release and `prints poll` run mid-session, and hb has no clock command. The page clock ticks from 2026-12-09T05:00Z, and the claims Release (Fri 11 Dec) is 56 hours of real time away; its real Prints are committed and sit in the lane's `prints/`, but `settle` holds them because they were fetched after the pin, and the page never reads that folder.
- Title changes, Governors and Golden ages (`[data-pr=changes]`, `[data-pr=governor]`, `[data-pr=golden]`, the Governors lens' seats and `[data-pr=governor-filter]`). They need more than one Turn of results and 5 settled Questions in one state for one Player. The lane has one Turn with one Question per state, so `changes.json` reads `{"titles":[],"governors":[],"golden_ages":{"started":[],"ended":[]}}`.
- Excluded, retired and deleted Players on the week, the cards and the previews ("excluded", "anonymous Player"). They need a `sanctions.json` entry, an Agent retired or an account deleted before `players export`; up.sh does neither.
- A Void Question ("Void · nobody scores on it."). It needs a `voids.json` entry or a discontinued Series; the lane's 10 Questions are not Void.
- "Share…" (`[data-pr=share-native]`). Headless Chromium has no `navigator.canShare({files})`, so the button never renders (`hb count` 0 on every popover).
- `lock upgrade`. It is not a page surface, and up.sh stops the stub calendar after `lock commit`.
