---
name: verify-us-game
description: Drive the real us-game locally and prove behavior with evidence. Primary surface is the web map and the Turn sheet served by the local Worker (sign in through the real signIn path via a stub GitHub consent page, draft and save Forecasts, register an Agent); second surface is the Agent HTTP API from web/agents.md. Boots an isolated lane (scratch web/ with Turn 2026-W49 open, local D1, own ports), or with --after-lock a post-Lock lane (Turn 2026-W50 locked and partly settled by the game's own pipeline, for Release week, the League, Share cards and /r/ and /t/ links), records a captioned video, and reads D1 back. Use to verify a change to the sheet, auth, agents, forecasts or results end to end, to reproduce a user-facing bug, or to run fresh LLM usability testers. Never production.
---

# verify-us-game

Every command runs from the root of the us-game checkout you want to verify (the user's folder or an ovnfs checkout of it). A lane is one isolated instance, named by you (`v1`, `pr47`, …). Set this in every shell you use:

```sh
S=.claude/skills/verify-us-game/scripts
```

The whole acceptance run, about 2 minutes:

```sh
$S/up.sh v1 && $S/doctor.sh v1
$S/browser.sh v1 start save10
$S/journey-save10.sh v1 "Ada V1"    # ~85 s; prints each step, ends "PASS journey-save10 … evidence=<dir>"
$S/browser.sh v1 stop               # renders <dir>/walkthrough.mp4
$S/down.sh v1                       # lists the evidence it kept
```

## Never production

Everything here talks to `http://127.0.0.1:<lane port>` only: `hbserver.py`, `owner.py` and `clockproxy.py` refuse a non-loopback origin. No command needs a Cloudflare login, `--remote` or `wrangler deploy`. If anything asks you to log in to Cloudflare, stop and report. The only GitHub involved is a local HTTPS stub that the browser reaches through `--host-resolver-rules`.

## Launch

```sh
$S/up.sh v1                        # picks free ports itself: Worker in 8801-8899, inspector in 9301-9399
$S/up.sh v2                        # a second lane side by side, even started at the same moment: other free ports
$S/up.sh v3 --after-lock           # a post-Lock lane (below)
$S/up.sh v4 --port 8850 --inspector 9350   # given ports instead; refused when taken
```

What it does, in order (about 10 s once `worker/node_modules` exists; the first run does `npm ci --prefix worker`):

1. Refuses if `/tmp/verify-us-game/<lane>/` exists. Picks the lane's ports with `ports.py`: the first port in 8801-8899 for the Worker and in 9301-9399 for its inspector (46900-47399 for a post-Lock lane's stub calendar) that nothing listens on and that no other lane's `/tmp/verify-us-game/*/ports` file claims. It picks under an exclusive lock on `/tmp/verify-us-game/.ports.lock` and writes `<lane>/ports` before releasing it, so lanes booted at the same moment never get the same port; `down.sh` drops the claim. `--port` and `--inspector` give a port instead and refuse it when taken or claimed. The ranges stay clear of `browser.sh` (47400-47899 and +1000) and `run_tester.py` (46400-46899, 49000-49499); `browser.sh start` claims its pair (`HB`, `HB_PAIR` in `<lane>/ports`) the same way, so browsers of two lanes started at the same moment get different pairs. Read the lane's origin from READY's `base=` or `BASE` in `lane.env`, never assume 8801; never drive a server you did not start.
2. Builds the scratch site `/tmp/verify-us-game/<lane>/web/`: every file of `web/` symlinked (so your edits to `web/js` are live), `data/game` a copy with `python3 -m game turn open --now 2026-11-27T21:00Z --offline` run in it. That opens Turn **2026-W49**, 10 Questions, Lock `2026-11-30T05:00:00.000Z`. The W49 packet is the committed one (`turn-open.log`: `2026-W49: already open as of 2026-11-29T14:47:46.696Z; the packet is kept`); only `current.json` is rewritten, to `{"open":"2026-W49","previous":"2026-W48"}`. That packet has no `series.label`, so titles lead with the unit: `dollars per gallon in California, the week ending Mon 30 Nov 2026?`. Any file in the copy over 25 MiB is deleted first and listed in `<lane>/dropped-assets.log`, because Workers refuse such an asset and `wrangler dev` will not start (see Gotchas).
3. Copies `worker/.dev.vars.example` to the lane (`DEV_AUTH=1`, `DEV_CLOCK=1`, `OPS_TOKEN=dev-ops-token`) and applies the D1 migrations into the lane's own `--persist-to` folder. The checkout's `worker/.dev.vars` and `worker/.wrangler/` are never read or written.
4. Starts `wrangler dev --ip 127.0.0.1 --assets <lane>/web --persist-to <lane>/state --env-file <lane>/dev.vars` in `tmux -L vug-<lane>` session `worker`, logging to `<lane>/worker.log`.
5. Writes `<lane>/lane.env`, syncs the Turn's Questions (`python3 -m game questions sync`) and checks D1 holds all 10.

Ready means playable, and `up.sh` prints it only then:

```
READY lane=v1 base=http://127.0.0.1:8801 turn=2026-W49 questions=10 lock_at=2026-11-30T05:00:00.000Z clock=2026-11-27T21:00:00.715Z checkout=/…/us-game@6694fb5f
```

On any failure it says where the logs are; run `down.sh <lane>` before retrying.

### Post-Lock lane

`up.sh <lane> --after-lock` boots a lane where a Turn has locked and some of its Prints have landed, for Release week, the League, Share and the `/r/` and `/t/` links (features/release-week-and-share.md). It takes about 12 s. Steps 1 to 5 above run with the changes below, and then the weekly cycle runs on the scratch copy.

1. Of the committed Turns the scratch copy keeps only the 2026-W50 packet and its `prints/` (the real 2026-12-07 EIA Prints, committed 2026-12-08, and the real 2026-12-11 claims Prints, committed the same day; the ledger already holds them, so `prints poll` writes none), and it drops `league.json` and `records/`, so every result on the lane is its own Players'. The claims Prints carry `fetched_at` 2026-12-11, after the lane's pin, so `settle` leaves them pending and the lane still settles the 5 EIA Questions only. `turn open --now 2026-11-30T05:00Z` leaves 2026-W50 open with Lock `2026-12-07T05:00:00.000Z`. It holds 5 EIA Questions (Release Tue 8 Dec 15:00Z) and 5 claims Questions (Release Fri 11 Dec).
2. `OTS_CALENDARS` in the lane's `dev.vars` points the stamp at `tests/game/stub_calendar.py`, run in tmux session `calendar` on the port picked from 46900-47399 (`CALENDAR` in `<lane>/ports`) until `lock commit` is done.
3. `seed_week.py` makes the Players through the Worker's API at `X-Dev-Now: 2026-12-02T12:00:00.000Z`. Ada (GitHub id 7101) signs in with `/auth/dev`, takes her name, saves all 10 Questions with her session cookie and registers the Agent "Ada Bot". The Agent saves all 10 with its token, `model` and `rationale`. Grace (GitHub id 7102) saves the 5 EIA Questions. Their ids go to `<lane>/week-players.json`.
4. The Worker's scheduled handler stamps the Lock at 2026-12-07T05:05Z (`/cdn-cgi/handler/scheduled`). Then `lock commit`, `turn baselines`, `turn open` (2026-W51) and `questions sync` run at 2026-12-07T05:05Z, `tests/game/make_raw.py` saves the EIA pages into `<lane>/raw`, and `prints poll --offline`, `players export`, `settle`, `league build` and `feeds build --site <base>` run at 2026-12-09T05:00Z. Every command writes into `<lane>/game` with `--ledger <lane>/game/series`, and each one and its output go to `<lane>/week.log`.
5. `lane.env` is rewritten with the pin `PIN=2026-12-09T05:00:00Z`, the open Turn 2026-W51 and `WEEK=2026-W50`, `WEEK_LOCK_AT=2026-12-07T05:00:00.000Z`.

```
READY lane=v3 base=http://127.0.0.1:8803 turn=2026-W51 questions=10 lock_at=2026-12-14T05:00:00.000Z week=2026-W50 week_lock_at=2026-12-07T05:00:00.000Z settled=5 pending=5 players=3 clock=2026-12-09T05:00:00.770Z checkout=/…/us-game@aa84a48d
```

The page then shows 2026-W50 as Release week until 2026-W51 locks, five days of lane time.

### Clock pin

The committed fixtures can open only the Turns around late November 2026, so the lane pins time instead of following the real clock: **pinned now = 2026-11-27T21:00Z + real seconds since `up.sh`** (2026-12-09T05:00Z on a post-Lock lane). The page clock starts there (Playwright `clock.install`, then ticks normally) and every `/api/`, `/auth/`, `/t/` and `/r/` request from the browser carries `X-Dev-Now` with the same instant, which the Worker honours because `DEV_CLOCK=1`. The scripted owner, the Agent journey and `clockproxy.py` send it too. With a raw `curl` add `-H "X-Dev-Now: $(source <lane>/lane.env; python3 $S/devnow.py $PIN $T0)"`; without it the Worker uses real time and, after 2026-11-30 05:00Z, answers `409 locked`. The Turn chip reads "locks in 2d 7h" for the first hour of a lane. `doctor.sh` fails once a lane has lived ~2 days.

## Doctor

```sh
$S/doctor.sh v1
```

Read-only. Run it first whenever anything looks off. Each line is `ok`, `FAIL` or `info`; exit 0 means `lane v1: healthy`. It checks: origin is loopback; the lane's tmux `worker` session is alive; the process on the port is **this lane's** Worker (its command line names `--persist-to /tmp/verify-us-game/<lane>/state`); `/api/x` answers `{"error":"not_found"}`; `DEV_AUTH` is on (`/auth/dev` 422 on a bad query); `DEV_CLOCK` is on (`X-Dev-Now: nonsense` → `bad_dev_now`); `current.json` opens the Turn and its packet serves 10 Questions; D1 holds the 10 synced Questions; the pinned clock is before the Lock; the checkout commit; and whether a browser is attached and answering. On a post-Lock lane it also checks that the pinned clock is past the Lock of `WEEK`, that `current.json` names it `previous`, that its dump, `scores.json`, `changes.json` and `league.json` are served, that a Print of it has landed by the pinned clock, and that `league.json` lists Players whose record is served.

## Drive

### Browser (primary surface)

```sh
$S/browser.sh v1 start save10      # recorded headless Chromium; evidence folder printed
source /tmp/verify-us-game/v1/hb.env   # HB_PORT, RUN_DIR, puts `hb` on PATH
hb goto /
hb wait-for '#pr-chip' 30
hb read '#pr-chip' aria-label      # Turn 2026-W49 · locks in 2d 7h · 0 saved
```

`hb help` lists every command. Journeys use the stable-handle commands, which act like a person and leave a screenshot per action:

| Command | Does |
|---|---|
| `hb click-on '<css>'` | moves the cursor to the element's centre and clicks; **refuses** (`… is covered at (x,y) by …`) if something else is on top, so a click never lands where a person's could not |
| `hb fill-in '<css>' <text>` | clicks the field, clears it, types |
| `hb wait-for '<css>' [secs]` | waits until visible |
| `hb read '<css>' [attr]` | text, an attribute, or `value` (the input's live value) of every match; no shot |
| `hb count '<css>'`, `hb box '<css>'`, `hb url`, `hb shot <name>` | read-only checks (`box` = x y w h, to aim a `hb drag`) and a named screenshot |
| `hb download '<css>'` | `click-on`, then saves the file the click downloads as `downloads/<the page's file name>` (`-2`, `-3` for a repeat); prints the path and size |
| `hb card-text` | read-only: the strings the last share card drew, one per line. hbserver keeps every string drawn on a 1600x900 canvas through an init script, which sets no app state |
| `hb clipboard` | read-only: the clipboard's text, such as the link Copy link wrote |
| `hb drag x1 y1 x2 y2`, `hb key <Key>`, `hb goto <path>`, `hb reload` | pixel drag, key press, navigation (these print a full `look`) |
| `hb say <text>` | caption burned into the video; say before each step |

Handles are the sheet's `data-pr` attributes (`[data-pr=save]`, `[data-pr=row][data-state=saved]`, …). `docs/agents/drive.md`, section "Play the open Turn on the map", lists all of them with their texts and states; the feature files name the ones each journey needs.

**Sign-in is the real path.** `[data-pr=signin]` links to `/auth/github?return=…`; the Worker's `startGithubSignIn` sets the OAuth state cookies and redirects to `https://github.com/login/oauth/authorize`. The browser resolves github.com to a local stub (port hb+1000, self-signed cert made per lane) that renders a consent page: `#ok` "Authorize ailabhq" goes to `/auth/dev` with the same return target, i.e. the Worker's own `signIn()`; `#cancel` goes to the real `/auth/github/callback?error=access_denied`. The account it signs in as comes from `browser.sh start … --gh-id N --gh-name "…" --gh-login … --gh-created ISO` (default: fresh id per run, "Ada Lovelace", created 2016). `--gh-created` within 90 days of the pinned clock gives the `account_too_new` refusal screen.

Scripted journeys run in the lane's attached browser, so `browser.sh <lane> start <run>` comes first; they print each step and exit non-zero at the first unexpected state, with `shots/fail.png`:

```sh
$S/journey-save10.sh v1 "Ada V1"           # the acceptance journey: 10 Drafts → sign in → name → Save → D1 proof
$S/journey-register-agent.sh v1 "Bot V1"   # same browser, after save10: My Agents → token → verified
$S/browser.sh v1 stop                       # finalizes the video, renders walkthrough.mp4
```

On a post-Lock lane the browser signs in as Ada, the Player `seed_week.py` made:

```sh
$S/up.sh v3 --after-lock && $S/doctor.sh v3
$S/browser.sh v3 start week --gh-id 7101 --gh-name "Ada Lovelace"
$S/journey-week.sh v3    # ~90 s: visitor links, sign in, chip, Release week, League, three Shares, previews, My record
$S/browser.sh v3 stop
```

### Agent API (second surface)

```sh
$S/journey-agent-put10.sh v1 @<RUN_DIR of register-agent>/agent-token.txt "claude-opus-5, naive band"
```

Follows `web/agents.md` with curl: `GET /api/session` as the Agent, `current.json`, the packet, one `PUT /api/forecasts/<Question>` with `model` per Question, `GET /api/forecasts?turn=`, then the D1 proof. For an Agent-only run without the browser, mint a token with the scripted owner (setup, not proof of the owner UI):

```sh
$S/owner.py mint v1 --owner-id 620001 --owner-name "Morgan Lee" --agent "Bot V1"   # {"owner":…,"agent":{…},"token":"…"}
```

### Fresh LLM testers (newcomer usability, optional)

`scripts/testers/run_tester.py <lane> --path human|owner|agent --id <id> --model <provider/model>` runs one sandboxed `omp` tester with human affordances only (the limited `testers/hb`, or curl plus `owner "<message>"` behind `clockproxy.py`), macOS `sandbox-exec` denying the checkout, `/tmp/verify-us-game` and the evidence root. The scripted owner (`owner.py serve`) registers the Agent under the name on the owner message's `type: <name>` line from `agents.md` (else `--agent`) and answers a refused name in the site's words. Afterwards: `testers/timeline.py RUNDIR`, `trim_video.py RUNDIR` (human, owner) or `testers/agent_replay.py RUNDIR` (agent), `testers/audit.py RUNDIR` (void any run with flags), `testers/metrics.py RUNDIR…`. Read the saved count from D1 with `proof-saved.sh`, never from the tester's claim. The prompts in `testers/prompts/` are the 2026-11 onboarding study's.

## Evidence

Everything lands in **`$VUG_EVIDENCE_ROOT/<UTC stamp>-<lane>-<run>/`**, default `~/.local/share/verify-us-game/`, outside the checkout and outside `/tmp`. Nothing in this skill deletes it.

| File | What |
|---|---|
| `walkthrough.mp4` | the run, idle time cut, captions (`hb say`), a red cursor dot and a lane tag |
| `video/*.webm`, `videos.json` | the raw recording |
| `shots/NNN.png`, `shots/<name>.png` | the page after every action, without the overlay |
| `events.jsonl` | every action, caption, `pageerror`, `console_error` and `http_error` (status ≥ 400) with seconds since start |
| `journey.log` | each step, expected vs observed state |
| `d1-proof.txt` | `proof-saved.sh`: the Player row and the last version per Question in the Turn, then `PASS`/`FAIL` |
| `d1-agent.txt`, `agent-token.txt` | register-agent: Agent, owner, token rows; the throwaway local token |
| `transcript.txt`, `packet.json` | agent-put10: every request and answer |
| `lane.env`, `persona.json` | lane, commit, ports, pin; the GitHub persona |
| `downloads/*.png`, `cards/*.txt` | journey-week: each card file as the page saved it, and its text from `hb card-text` |
| `previews.txt`, `week-files/`, `d1-week.txt` | journey-week: the Worker's `/r/` and `/t/` preview tags; `scores.json`, `changes.json`, `league.json` and Ada's record; each Player's saved Questions in the locked Turn from D1 |

Proof standards:

- Drive the user path: the sheet's own controls, the real `/auth/github` redirect, the API exactly as `agents.md` shows. Never call `/api/players` or `/api/forecasts` behind the page's back to make a browser journey pass, and never set app state with `page.evaluate`.
- Capture the action and the result: the shot after each action plus the video; for a save, the rows reading `Saved … · v1 · receipt …`.
- Confirm side effects in D1, not only on screen: `$S/proof-saved.sh <lane> "<display name>" [expected]` (Forecasts) or `$S/d1.sh <lane> "<sql>"` (any table; read-only, on a copy).
- The only stand-ins are production boundaries: GitHub (consent stub → `/auth/dev` → `signIn()`), the clock (pin), and the OpenTimestamps calendars (the repo's stub calendar on a post-Lock lane, untouched otherwise). A post-Lock lane's EIA Prints are the committed real ones (`turns/2026-W50/prints/`, as are the claims Prints, which the pin holds pending), not fetched; `prints poll --offline` reads saved agency pages for the rest. Say so when reporting.
- Report a failed journey as failed with its `journey.log` line and `fail.png`. Do not loosen a check to make it pass.

## Cleanup

```sh
$S/down.sh v1
```

`down.sh` runs `browser.sh <lane> stop` itself when a browser is still attached, so the video is never lost; call `browser.sh stop` alone when you want the video but keep the lane for another run.

It kills only `tmux -L vug-<lane>` (the Worker and browser it started), verifies the lane's ports are free (a straggler is killed only if its command line names the lane folder), deletes `/tmp/verify-us-game/<lane>/`, and lists the evidence folders it kept. It never kills by process name. Run it after every failed attempt too.

## Helpers

All in `scripts/`, executable:

| Script | Use |
|---|---|
| `up.sh <lane> [--after-lock] [--port N] [--inspector N]` | launch on free ports it picks (or the given ones); `--after-lock` for the post-Lock lane |
| `doctor.sh <lane>` | health, read-only |
| `browser.sh <lane> start <run> [--gh-*]` / `stop` | recorded browser + evidence folder |
| `hb …` | drive the browser (`hb help`) |
| `journey-save10.sh <lane> ["Name"]` | human path: 10 saved, D1-proved |
| `journey-register-agent.sh <lane> "<Agent>"` | owner UI: Agent + token, verified |
| `journey-agent-put10.sh <lane> <token\|@file> [model]` | Agent API: 10 PUTs, D1-proved |
| `journey-week.sh <lane>` | post-Lock lane: Release week, League, Share, `/r/` and `/t/` links, My record |
| `seed_week.py <lane> --now ISO` | the post-Lock lane's Players and Forecasts via the API (up.sh runs it) |
| `proof-saved.sh <lane> "<Name>" [n] [--out f]` | D1: live Forecasts per Player in the Turn |
| `d1.sh <lane> "<sql>" [-list\|-json]` | D1 query on a copy |
| `owner.py mint\|serve <lane> …` | scripted owner (token via API) |
| `clockproxy.py <lane> --port P` | pinned-clock reverse proxy for clients that cannot add headers |
| `devnow.py PIN T0` | the pinned instant |
| `ports.py <lane-dir> [--add] NAME=LO-HI[+OFF]\|NAME=N …` | picks and claims a lane's ports under a lock (up.sh and browser.sh run it) |
| `trim_video.py RUNDIR` | re-render `walkthrough.mp4` |
| `down.sh <lane>` | teardown |

Requirements, checked by the scripts: macOS or Linux shell, `tmux`, `sqlite3`, `openssl`, `ffmpeg`, Node/npm, and a `python3` with Playwright (found as `$VUG_PY`, `/opt/miniconda3/bin/python3` or `python3`; install the browser once with `python3 -m playwright install chromium`). Testers need macOS (`sandbox-exec`) and `omp`.

## Feature map

`features/README.md` indexes the user-facing features and how to prove each. A proof is complete only when it covers every entry point the feature's file lists.

## Gotchas

- On the pre-Lock lane the page requests `data/game/turns/2026-W48/packet.json` (the previous Turn, absent in the scratch copy) and logs a 404 on load and again about once a minute while open (the loader retries a failed file). Expected; any other `http_error` or a `pageerror` in `events.jsonl` is a finding. A post-Lock lane logs none.
- A fresh browser per `browser.sh start`, so each run is a first visit (strip, coach marks, no Drafts). Two runs in one lane share D1: reuse of a display name answers 409 `name_taken` on the name form.
- Edits under `web/` are live (symlinked) and `wrangler dev` restarts the Worker when `worker/src` changes; rerun a journey that overlapped such a change instead of debugging it.
- hbserver is single-threaded Playwright: one `hb` command at a time per browser. Never run two `hb` calls in parallel against the same lane.
- On the pre-Lock lane `#turn=week` falls back to Question 1 and `/r/…` answers 404, because nothing has locked. Use `up.sh --after-lock` for anything after a Lock.
- The post-Lock lane runs the Lock-day commands only as setup (`up.sh`'s `week.log`). It does not run `lock upgrade`. The claims Release is 56 hours of lane time after the pin and nothing polls for it, so no Print lands while a page is open.
- The pre-Lock lane serves the committed `locks.ics`, `turn.ics` and `feed.xml`, built for real time (Turns from 2026-W50 on), not for the pinned clock. The post-Lock lane rebuilds them with `feeds build --site <base> --now 2026-12-09T05:00Z`.
- `hbserver did not start` with `Executable doesn't exist at …/ms-playwright/chromium_headless_shell-NNNN/…` in `browser.sh`'s output: the `python3` Playwright was upgraded past the browsers cached under `~/Library/Caches/ms-playwright`. Run `python3 -m playwright install chromium` with the same `python3` (`$VUG_PY`, else `/opt/miniconda3/bin/python3`), then `browser.sh <lane> start …` again; the lane itself stayed healthy.
- `walkthrough.mp4 not rendered` after `browser.sh <lane> stop` / `down.sh`, with `ffprobe … died with <Signals.SIGABRT: 6>`: the host's ffmpeg cannot load a shared library (seen 2026-12-18: `Library not loaded: /opt/homebrew/opt/x265/lib/libx265.217.dylib` from `ffprobe -version`). The run is unaffected: the raw recording stays in `<evidence>/video/*.webm`, and `shots/`, `events.jsonl` and the D1 readbacks are written as usual. Reinstall ffmpeg for the host (`brew reinstall ffmpeg`, not tried here), then `trim_video.py <evidence>` re-renders the mp4.
- `the Worker did not start` with `Asset too large` and `Cloudflare Workers supports assets with sizes of up to 25 MiB` in `worker.log`: a committed file under `web/data/game` passed 25 MiB (2026-12-19: `turns/2026-W51/prints/266111cc….gz`, a 25.4 MiB raw agency page that `game prints` keeps for provenance; nothing on the page or Worker reads it). `up.sh` drops every such file from the lane's scratch copy and writes the names to `<lane>/dropped-assets.log`, so the lane boots; if a lane still fails on a different size or file, `find web/data/game -size +25M` names the file. The checkout is not touched.
