# Operating us-game

This is the operator's runbook. It lists what the game needs to run, the launch steps in order, and the commit for each act only the operator can do. How a workflow or a command works is in [`agents/drive.md`](agents/drive.md), and this file links its sections instead of repeating them. [ADR 0001](adr/0001-public-lock-dumps.md) explains why every operator act is a public commit and not an admin screen.

## What runs where

| Part | Where | Holds |
|---|---|---|
| The site and the API | One Cloudflare Worker, `us-game`, on `https://game.ailab.to`, on the Workers Free plan | `web/` as static assets, the `/api/`, `/auth/`, `/t/` and `/r/` routes, and the Lock stamp cron |
| Players, tokens, open Forecasts | Cloudflare D1, `us-game` | Only private or pre-Lock state. D1 Time Travel restores any minute of the last 7 days |
| Turn packets, Lock dumps, Print snapshots, scores, the League | `web/data/game/` in this repo | Everything public. Scoring runs only here, so anyone can reproduce it |
| The weekly cycle and the deploy | GitHub Actions on the runner `john-usgame-1`, labels `[self-hosted, usgame]` | `game-turn`, `game-lock`, `game-prints` and `deploy` |
| The watchdog | GitHub Actions on `ubuntu-latest`, started by the Worker's cron | `game-watchdog`, which opens an issue when `game-prints` has had no successful run for 3 hours. [The watchdog](agents/drive.md#the-watchdog) |

The [Deploy](agents/drive.md#deploy) section of `agents/drive.md` says what starts a deploy, how to roll back and how to read a failed one. The [Weekly schedule](agents/drive.md#weekly-schedule) section lists every cron, the `GAME_LIVE` switch, how data reaches production and how to read a failed run.

## Secrets and variables

The Worker reads four secrets, set in the Cloudflare dashboard under Workers & Pages → us-game → Settings → Variables and Secrets. A fifth, `GITHUB_DISPATCH_TOKEN`, is set with `wrangler secret put` and is listed below. A sixth, `SESSION_SECRET`, appears in older plans. The Worker does not read it, so do not create it.

| Worker secret | What it is |
|---|---|
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | The GitHub OAuth app in the ailabhq org. Callback `https://game.ailab.to/auth/github/callback` |
| `GITHUB_ID_SALT` | Random string that keys the hashes of deleted accounts. Never change it after launch, because a new salt lets every deleted account sign up again |
| `OPS_TOKEN` | Random string. Every `/api/ops/` route answers only to it |
| `GITHUB_DISPATCH_TOKEN` | Fine-grained token for `ailabhq/us-game` with Actions: read and write. The Worker's cron starts the game workflows with it, and every tick fails without it. It expires, so note the date. [Weekly schedule](agents/drive.md#the-worker-starts-the-runs) |

The repo holds four Actions secrets and two variables.

| Actions secret | Used by |
|---|---|
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | `deploy.yml` only |
| `OPS_TOKEN` | `game-turn` (`questions sync`) and `game-prints` (`players export`). Holds the same value as the Worker's secret of that name |
| `WORKER_ORIGIN` | The game workflows. `https://game.ailab.to` |

| Actions variable | What it does |
|---|---|
| `GAME_CONTACT_EMAIL` | The contact in the User-Agent of every request to an agency, as `us-game/0 (<contact>)`. Use an address someone reads. BLS answers 403 to a User-Agent that carries a URL, so keep it contact-only |
| `GAME_LIVE` | `1` turns every game workflow on. Unset, every game job reads skipped. See [The `GAME_LIVE` switch](agents/drive.md#the-game_live-switch) |

[Secrets and variables](agents/drive.md#secrets-and-variables) in the Deploy section lists what the Worker does with one of its secrets unset.

## Launch steps

Steps 1 to 3 are done. Keep them as the steps for a fresh setup, such as a second deployment. The Deploy section's [operator's one-time steps](agents/drive.md#the-operators-one-time-steps) give the detail for steps 1 and 2.

1. **Done.** The Cloudflare zone `ailab.to`, the D1 database, the API token and the custom domain `game.ailab.to`.
2. **Done.** The GitHub OAuth app in the ailabhq org.
3. **Done.** The four Worker secrets, and every Actions secret and variable except `GAME_LIVE`.
4. **Bring the BLS ledgers current, before Monday 7 December 2026 05:05Z.** The committed ledgers for `bls_laus` and `bls_ces` end at state 2026-09 (CES metros at 2026-08), and BLS has published later months. The nearer deadline is the 2026-W51 Turn, which opens on Monday 7 December 2026 at 05:05Z. Its 3 BLS Questions get a Naive from state 2026-09 (metro 2026-08) unless the ledgers are committed before then. The later deadline is March 2027. `fetch` reaches back only 3 archived releases, so state 2026-10 drops out after the state release of 15 March 2027, and metro 2026-09 after the metro release for December 2026 is archived. Run it on your own machine, in a clone of `main` with `gh` signed in. BLS accepts it: `api.bls.gov` answers 200, and with the contact-only User-Agent the code sends, so do `www.bls.gov` and `download.bls.gov`. The `bls_ces` fetch reads a 326 MB flat file and is slow.

	```sh
	git switch main && git pull --rebase
	python3 -m game fetch bls_laus
	python3 -m game fetch bls_ces
	git status --short web/data/game/series | head
	python3 -m unittest discover -s tests
	git add web/data/game/series
	git commit -m "game: refresh the BLS ledgers"
	git push
	sha=$(git rev-parse HEAD); id=
	while [ -z "$id" ]; do id=$(gh run list -R ailabhq/us-game -w ci -c "$sha" -L 1 --json databaseId -q '.[0].databaseId'); sleep 3; done
	gh run watch "$id" -R ailabhq/us-game --exit-status
	```

	Each `fetch` prints `<source>: <n> Series, <k> new Prints`. `git status` lists the changed ledger files, and a `k` of 0 means nothing was new, so stop and read the output. The tests read the committed ledgers and hold when a refresh adds later months. Step 4 is done when `gh run watch` exits 0, which is CI green on that commit. The files are under `web/`, so once they reach `main` they start a deploy.
5. **Make the repo public, no later than the first Lock.** The proof in ADR 0001 is a Lock dump committed to the public repo and stamped, so anyone can check its commit and its `.ots`. A private repo cannot show that.

	```sh
	gh repo edit ailabhq/us-game --visibility public --accept-visibility-change-consequences
	```

	Read [Read a CI run](agents/drive.md#read-a-ci-run) first. The CI job skips a pull request from a fork, so a stranger's code never runs on the runner. Public also starts the 60-day schedule rule below.
6. **Confirm `john-usgame-1` is online.** Every workflow needs it. `online` and `false` (not busy) is what you want:

	```sh
	gh api repos/ailabhq/us-game/actions/runners --jq '.runners[] | [.name, .status, .busy]'
	```

7. **Merge the launch PR**, the one that added this file. The merge touches `web/**`, so `deploy.yml` redeploys the site with the rebrand. `gh run watch -R ailabhq/us-game` follows it. Then check the site:

	```sh
	curl -s https://game.ailab.to/ | grep -o '<title>[^<]*'
	curl -s https://game.ailab.to/agents.md | head -3
	curl -s https://game.ailab.to/api/session
	```

	The title reads `us-game`, `agents.md` answers, and the session reads `{"player":null}`.
8. **Set `GAME_LIVE` to `1`.**

	```sh
	gh variable set GAME_LIVE -R ailabhq/us-game --body 1
	```

	From here the crons run. To stop everything, `gh variable delete GAME_LIVE -R ailabhq/us-game`. A job already running finishes.
9. **Dispatch `game-turn.yml` to open the first Turn.** The open Turn is the one after the Turn whose week holds now, and it locks at the next Monday 00:00 ET.

	```sh
	gh workflow run game-turn.yml -R ailabhq/us-game --ref main
	gh run watch -R ailabhq/us-game
	```

	The job commits `game: open the next Turn` to `main` and starts a deploy. Check that `https://game.ailab.to/data/game/current.json` names the Turn and that the site shows its sheet. The Turn must open before you do step 10, because the Worker takes a Forecast only for a synced Question.
10. **Register "polloi ensemble".** See the next section.

After step 9 the first Lock decides what you watch. Repo public before it, the runner online, and `game-lock` committing the dump and its `.ots` within the hour. A Lock whose `.ots` is still 404 after the last Monday cron run (06:55 UTC) is a calendar or CPU-limit failure that nothing alerts on, so look.

## Register "polloi ensemble"

"polloi ensemble" is the operator's own Agent, and its name is reserved so that only this route takes it. It must belong to a human Player, so first sign in on `https://game.ailab.to` and sign up with your own name. Your GitHub account must be at least 90 days old. Then read your Player id:

```sh
curl -s -b <your session cookie> https://game.ailab.to/api/session
```

The id is `player.id` in the answer. In a browser, open the network tab on the page's own `/api/session` request. Register the Agent:

```sh
curl -s -X POST -H "Authorization: Bearer $OPS_TOKEN" -H 'Content-Type: application/json' \
	-d '{"owner":"<your player id>","name":"polloi ensemble"}' https://game.ailab.to/api/ops/agents
```

The answer is a 201 with `{"agent":{…},"token":"<43 characters>"}`. The token shows once, so store it where the ensemble's runner reads it. The Agent has `operator_run` 1, which the League shows, and it counts toward your 3 active Agents. It forecasts like any Agent, with `PUT /api/forecasts/<question>` and a `model` on every write, as `https://game.ailab.to/agents.md` explains. Its Forecasts go into the same public dump as everyone's, which is why the proof exists.

## The operator's acts

Each act is a commit to `main`. The weekly jobs also commit to `main`, so run `git pull --rebase` first. A commit that changes a file under `web/` starts a deploy, and these files are under `web/data/game/`, so each act deploys. If branch protection asks for a pull request, open one with the same change.

| Act | File, from the repo root | Commit it |
|---|---|---|
| Featured swap | `web/data/game/featured/<turn>.json` | Before the Turn opens |
| Postponement | `web/data/game/postponements.json` | When the agency announces the delay |
| Void | `web/data/game/voids.json` | After the Release time has passed |
| Erratum | `web/data/game/errata.json` | After the first Print's snapshot is committed |
| Sanction | `web/data/game/sanctions.json` | After an integrity review |

The files hold `[]` until the first act. Every command that reads one exits 1 on a bad entry and writes nothing, so a typo stops the job and does not corrupt a Turn. Run the command by hand from a checkout first when in doubt. The shapes are in [The Turns](agents/drive.md#turns), [Settle](agents/drive.md#the-weekly-cycle) and [The League](agents/drive.md#the-league) parts of `agents/drive.md`.

**Featured swap.** `{"featured": ["EIA-TX", "EIA-CA"]}` in `featured/2026-W51.json`. At most 2 Series. Each replaces the drawn Series with the lowest key in its own Release. A Series that is not eligible that week, or that the draw already picked, makes `turn open` exit 1. Replay it by hand before you commit: copy `web/data/game/` to a scratch folder, add the file there and run `python3 -m game turn open --now 2026-12-07T05:05Z --offline --data <scratch folder>`. On the saved pages in the repo, 2026-W51 draws EIA-DENVER, EIA-MN, EIA-SEATTLE and EIA-WA, so this pair works there and a pair with EIA-WA exits 1. The live draw reads the agencies' current pages and can differ, so check your own pair against what the Turn will draw. There is no amendment window, so commit it before `game-turn` opens the Turn at the previous Lock, which is Monday 00:05 ET.

```sh
git commit -m "game: feature EIA-TX and EIA-CA in 2026-W51"
```

**Postponement.** An entry `{"release": "eia-2026-12-08", "at": "2026-12-16T15:00:00.000Z", "announced_at": "2026-12-03T17:00:00.000Z"}`. `release` is the Release's id from the Turn's `packet.json`, and both instants are UTC with milliseconds. An entry counts once `announced_at` has passed. A delay announced before the Lock moves its Questions to the Turn that holds `at`, and one announced after the Lock leaves them where they are. Once the agency's page shows the new date, the schedule already has it, and `turn` commands exit 1 on an entry for a Release that no packet holds yet, so delete that entry. After you commit and push, run `game-prints` to mark the Questions moved. When it has finished, run `game-turn` to send the new Lock to the Worker. Do both before the old Lock. [INFERENCE: `questions sync` runs only in `game-turn`, and `turn refresh` runs in `game-prints`, so a delay announced mid-week needs both dispatches. Not rehearsed.]

Wait for `game-prints` to finish before you dispatch `game-turn`, because a dispatched run checks out `main` as it was at dispatch time and would miss the packet that `game-prints` pushes.

```sh
git commit -m "game: postpone eia-2026-12-08 to 16 December"
git pull --rebase && git push
last() { gh run list -R ailabhq/us-game -w game-prints.yml -e workflow_dispatch -L 1 --json databaseId -q '.[0].databaseId'; }
old=$(last)
gh workflow run game-prints.yml -R ailabhq/us-game --ref main
while id=$(last); [ "$id" = "$old" ]; do sleep 3; done
gh run watch "$id" -R ailabhq/us-game --exit-status &&
gh workflow run game-turn.yml -R ailabhq/us-game --ref main
```

The loop waits until the newest dispatched `game-prints` run is a new one, which is yours. `gh run watch --exit-status` follows it and exits 1 if it fails, and then the `&&` stops `game-turn` from starting. Read the failure first, as in [Read a CI run](agents/drive.md#read-a-ci-run).

**Void.** An entry `{"question": "EIA-CA/2026-12-07", "reason": "<what the agency said>"}`. The agency's own Voids, a footnote `X` or a suppressed value, and a discontinued Series need no commit, because the pipeline applies them. Use this for the 180-day backstop. When no Print has appeared 180 days after the Question's scheduled Release, declare it Void and cite the agency's silence in the reason. An entry applies once the Question's Release time has passed. A Void Forecast scores nothing for anyone, every Baseline included, and `n` drops by one for each Player who had the Question. The next `game-prints` run, or a dispatch, settles it.

```sh
git commit -m "game: void EIA-CA/2026-12-07, no Print 180 days after its Release"
```

**Erratum.** An entry `{"question": "EIA-CA/2026-12-07", "notice": "<the agency's notice URL>", "value": 3.12}`, or `"void": "<reason>"` in place of `value`. Use it only for an agency-declared correction of the first Print, such as a BLS footnote `C` or an errata notice, published before that Series' next scheduled Release. Nothing detects errata by itself, because routine revisions would flood it. An erratum applies only after the Question's first-Print snapshot is committed, and before then the Question stays pending.

```sh
git commit -m "game: erratum for EIA-CA/2026-12-07, per the agency's notice"
```

**Sanction.** An entry `{"player": "<player id>", "action": "exclude", "reason": "<public reason>"}`. `player` is the text id from `players.json`. `exclude` removes rank, Title and Governor and marks the Player Excluded, with their Points still shown. `relabel` applies to an Agent whose Forecasts a human edited, and it lists the Player as a human with its record intact. A Player can hold one of each. A sanction changes no one else's Points. The reason is public, so write it for a stranger.

```sh
git commit -m "game: exclude <player id> after an integrity review"
```

After any act, the next `game-prints` run (it commits only when the tree changed) rebuilds scores and the League. To see it sooner, dispatch it:

```sh
gh workflow run game-prints.yml -R ailabhq/us-game --ref main
```

## Review a Player's integrity

Nothing detects a breach by itself. A report arrives as a GitHub issue labelled `integrity`, and you decide it from the public dumps and the private version history. The private history never leaves D1, and the operator can read it. Look up a Player's id in `web/data/game/players.json`, then:

```sh
curl -s -H "Authorization: Bearer $OPS_TOKEN" "https://game.ailab.to/api/ops/versions?player=<player id>"
```

The answer is `{"player":"<id>","versions":[…]}` in Question then version order, and each version lists `question`, `version`, `low`, `median`, `high`, `model`, `rationale`, `server_time`, `receipt` and `tombstone`. Look for many Forecasts rewritten a minute before a Lock, one person's rationales across Players, or an Agent whose `model` says a human. Without `player` the route answers 422 `bad_query`. If the review ends in a sanction, the commit above is the whole act.

## Keep the schedule alive

In a public repository GitHub disables scheduled workflows when the repository has had no activity for 60 days ([GitHub's rule](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)). The weekly cycle commits to `main` every week, which keeps the schedule alive while it runs. If `GAME_LIVE` was off, or the cycle failed for about two months, open each workflow under Actions. A disabled one shows a banner saying so. Press Enable workflow, or push any commit and dispatch once.

## When to pay the $5

The account stays on the Workers Free plan. Move to Workers Paid only when a Free limit is actually hit. Nothing in the repo changes when you do, because Paid raises the CPU limit to 30 seconds by default and removes the daily request cap. Subscribe in the dashboard under Workers & Pages → Plans.

The Free limits are 10 ms of CPU per request and per Cron Trigger, 100,000 requests a day, 50 subrequests per request and 20,000 static asset files per version. The [Deploy](agents/drive.md#deploy) section lists them and the asset count. Two are known pressure points.

- **The `/r/<player>/<turn>` and `/t/<turn>` link pages.** Each parses `scores.json` and `league.json`, which are 2.08 MB and 1.16 MB at 3,700 Players. The probe behind the link pages (PR #55) measured medians of 8.6 ms for `/r` and 9.7 ms for `/t` at that size, against the 10 ms limit. That was wall time on a Mac, not the CPU Cloudflare counts, and it leaves 1.4 ms for `/r` and 0.3 ms for `/t`. A page that crosses the limit shows the visitor who followed a shared link an error page, and the map is unaffected.
- **The Lock stamp.** The Monday cron hashes the dump and posts to the OpenTimestamps calendars, and a Cron Trigger has the same 10 ms limit. Its CPU at 3,700 Players has not been measured. A failed stamp leaves the Lock's `.ots` missing, and the next 5-minute run retries until 06:55 UTC.

To see an exceeded-CPU error, open the dashboard at Workers & Pages → `us-game` → Metrics, select Errors, and read the Invocation statuses graph. A request that hit the limit counts as `Exceeded CPU Time Limits`. The visitor sees Cloudflare error 1102, "Worker exceeded resource limits". In Workers Logs the outcome is `exceededCpu`. Check it on the Monday after the first Lock, and again whenever the Player count doubles.

## When something breaks

- A deploy failed, or the site is wrong after one. [Read a failed deploy](agents/drive.md#read-a-failed-deploy), then [Roll back](agents/drive.md#roll-back). A rollback lasts only until the next push to `main`, so revert the bad commit too.
- A scheduled job failed. [Read a failed run](agents/drive.md#read-a-failed-run) maps each failing step to its cause. A scheduled run that failed has opened, or commented on, an issue titled `<workflow>: scheduled run failed` with the failing step and the end of its log.
- A job never starts, or sits queued. Check the runner, as in step 6.
- Stop the game. Delete `GAME_LIVE`. The map and the sheet keep serving, and no job touches the Worker, an agency or `main`.
