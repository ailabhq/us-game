# Drive the running site

A live lane boots the site from a checkout of the PR head and drives it with Playwright. This file lists the commands, the ports and the page handles a lane uses. A PR that adds something a lane must boot, such as the Worker or the `game` pipeline, adds its section here.

## Ports

| Port | Server |
|---|---|
| 8765 | The site from `web/`, run by `python3 -m pipeline serve`. |
| 8787 | The site and the API from one Worker, run by `npm run --prefix worker dev`. |
| 8799 | Pristine usaciv `web/`, the baseline for regression and perf lanes. |
| 9511 | The stub OpenTimestamps calendars of `tests/game/stub_calendar.py`, for the weekly cycle on a local Worker. |

## Boot the site

The site has no build step, because `web/data/` ships prebuilt. On the operator's machine `python3` is `/opt/miniconda3/bin/python3`. The pipeline uses only the standard library, so any Python 3.11 or later runs it.

Start tmux on a private socket with `tmux -L <lane>`, where `<lane>` is a name no other lane uses, such as `p01-w4`. A shared default tmux server can give a new session the working directory of an ovnfs checkout that was removed. The server then fails with "No module named pipeline" or Errno 70.

1. From the checkout root, start the server in tmux:

	```sh
	tmux -L <lane> new-session -d -s site -c "$PWD" 'python3 -m pipeline serve --port 8765'
	```

2. Wait until the server answers:

	```sh
	until curl -sf http://127.0.0.1:8765/ -o /dev/null; do sleep 0.5; done
	```

3. When the lane is done, stop the server with `tmux -L <lane> kill-server`.

## Boot the site with the Worker

The Worker in `worker/` serves `web/` as static assets and answers the four prefixes `/api/`, `/auth/`, `/t/` and `/r/` on the same origin. It runs locally under `wrangler dev` with a local D1 database. No command in this section needs a Cloudflare login. If one asks for it, stop and report.

1. From the checkout root, install wrangler, copy the dev variables, and apply the migrations to the local D1 database:

	```sh
	npm ci --prefix worker
	cp worker/.dev.vars.example worker/.dev.vars
	npm run --prefix worker db:local
	```

	`db:local` applies every migration in `worker/migrations/` that the local database lacks. A second run prints "No migrations to apply!".

2. Choose the two ports for this lane, and check that both are free. `wrangler.toml` sets port 8787 and inspector port 9229. A lane that runs alone uses those. If other lanes run a Worker at the same time, give each lane its own pair away from the defaults, such as 8801 and 9301 for lane 1 and 8802 and 9302 for lane 2:

	```sh
	port=8801 inspector=9301
	lsof -nP -iTCP:$port -sTCP:LISTEN
	lsof -nP -iTCP:$inspector -sTCP:LISTEN
	```

	If either `lsof` prints a line, another server holds that port. Choose another pair and check again. Never go on against a port that is taken, because the lane would drive that other server.

3. Start the Worker in tmux on those ports, and copy its output to a log file of this lane:

	```sh
	log=/tmp/worker-<lane>.log
	rm -f "$log"
	tmux -L <lane> new-session -d -s worker -c "$PWD" "npm run --prefix worker dev -- --port $port --inspector-port $inspector 2>&1 | tee $log"
	```

	When `wrangler dev` exits, the tmux session ends with it. The log file stays.

	`npm run dev` runs `wrangler dev --infer-origin-from-routes=false`. `wrangler.toml` names the route `game.ailab.to`, and without the flag the Worker reads that host as its origin, so the `redirect_uri` of `/auth/github` points at the production host. Start the Worker through `npm run --prefix worker dev`, never `wrangler dev` alone.

4. Wait until this lane's Worker is ready, or until it fails:

	```sh
	until grep -sqE "Ready on http://localhost:$port|ERROR" "$log" || ! tmux -L <lane> has-session -t worker 2>/dev/null; do sleep 0.5; done
	grep "Ready on http://localhost:$port" "$log" && curl -s "http://127.0.0.1:$port/api/x"
	```

	Go on only when the second command prints the "Ready on" line and then `{"error":"not_found"}`. Otherwise read the log with `cat "$log"`, stop the lane with `tmux -L <lane> kill-server`, and start again at step 2 with another pair. "Address already in use" in the log means that another server took one of the ports.

5. When the lane is done, stop the Worker with `tmux -L <lane> kill-server`.

The local D1 database is one SQLite file under `worker/.wrangler/state/v3/d1/`. Read it with `sqlite3` for diagnostics only:

```sh
sqlite3 "$(find worker/.wrangler/state/v3/d1 -name '*.sqlite' ! -name metadata.sqlite)" .tables
```

In an ovnfs checkout, `sqlite3` fails on that file with "unable to open database file". Copy the folder with its `-wal` file to a path of your own lane first, then read the copy. The `-X` flag skips extended attributes, which can make a plain `cp -R` fail with "Attribute not found" and exit 1:

```sh
rm -rf /tmp/d1-copy-<lane> && cp -RX worker/.wrangler/state/v3/d1/miniflare-D1DatabaseObject /tmp/d1-copy-<lane>
sqlite3 "$(find /tmp/d1-copy-<lane> -name '*.sqlite' ! -name metadata.sqlite)" .tables
```

To start from an empty database, stop the Worker, delete `worker/.wrangler/`, and run `db:local` again. Git ignores `worker/.dev.vars`, any other `worker/.dev.vars.*` file except the example, `worker/.env` and `worker/.wrangler/`.

The local database file is named after `database_id` in `wrangler.toml`. A `worker/.wrangler/` built before the production id landed is never read, and the Worker starts with an empty database until `db:local` runs again.

## Sign in on the Worker

`worker/.dev.vars.example` sets `DEV_AUTH=1`, `DEV_CLOCK=1` and placeholder GitHub values, so a lane never needs a GitHub OAuth app. These two flags live only in `worker/.dev.vars`, never in `wrangler.toml`.

The examples below use the shell variable `port` from the Worker boot, plus these two:

```sh
base=http://127.0.0.1:$port
jar=/tmp/cookies-<lane>.txt
```

1. Sign in with the dev login. `github_id` is any positive integer, and `created_at` is the GitHub account's creation time:

	```sh
	curl -s -i -c "$jar" "$base/auth/dev?github_id=7&created_at=2020-01-01T00:00:00Z"
	```

	The answer is a 302 with a `session` cookie. Two optional parameters exist. `name` stands in for the GitHub profile name, and `return` is the path to land on, `/` by default. The redirect adds `signup_name=<name>` only when the GitHub id has no Player yet and the profile has a name. The GitHub login is never sent.

2. Sign up as a human Player:

	```sh
	curl -s -b "$jar" -X POST -H 'Content-Type: application/json' -H "Origin: $base" \
		-d '{"display_name":"Ada"}' "$base/api/players"
	```

	The Worker stores the name with each run of whitespace collapsed to one space and the ends trimmed. It refuses with 422 `invalid_name` a name that is empty or longer than 40 characters. It also refuses U+2800 and any control, format or default-ignorable character, such as U+200B, U+034F or U+3164, with two exceptions for emoji, meaning `Extended_Pictographic` characters. U+FE0F is allowed right after an emoji (`❤️`) or before the keycap U+20E3 (`1️⃣`). U+200D is allowed between two emoji (`👩‍💻`), and the first of them may carry U+FE0F or a skin-tone modifier.

	Two names clash when their `display_key` is equal. The key is the name after NFKC, removing U+FE0E and U+FE0F, collapsing whitespace, trimming, `toUpperCase()` and then `toLowerCase()`, so `Ada ❤` and `Ada ❤️` clash. A clash answers 409 `name_taken`. "Naive", "Spread", "polloi ensemble" and every name whose key starts with "deleted player", such as "Deleted player9", answer 409 `name_reserved`.

3. Read the session:

	```sh
	curl -s -b "$jar" "$base/api/session"
	```

4. Delete the account:

	```sh
	curl -s -i -b "$jar" -X DELETE -H 'Content-Type: application/json' -H "Origin: $base" "$base/api/account"
	```

`POST /auth/logout` ends one session. Like every write that carries the session cookie, it needs `Content-Type: application/json` and an `Origin` equal to the origin the request went to. Otherwise the Worker answers 403. A browser sends a matching `Origin` on its own. The session cookie is `Secure`, and both curl and Chromium send it to `http://127.0.0.1`.

`GET /api/session` answers one of three shapes:

| State | Body |
|---|---|
| Signed out | `{"player":null}` |
| Signed in, no Player yet | `{"player":null,"signed_in":true}` |
| Signed in with a Player | `{"player":{"id":"<uuid>","kind":"human","display_name":"Ada"},"has_saved_forecast":false}` |

A refused sign-in also answers 302, with no session cookie. The same holds for every failure of `/auth/github/callback`, which a browser reaches by navigation, so it never answers JSON. The answer clears the `oauth_state` and `oauth_verifier` cookies, and the redirect target carries the reason:

| Reason | Query on the target |
|---|---|
| The account is younger than 90 days | `signin_error=account_too_new&joins_at=<created_at + 90 days, ISO 8601>` |
| The GitHub id belongs to a deleted account | `signin_error=account_deleted` |
| The visitor denied access on GitHub | `signin_error=access_denied` |
| `state` is missing or differs from the `oauth_state` cookie | `signin_error=state_mismatch`, on `/`, because the target in an unchecked `state` is not trusted |
| The callback has no `code` | `signin_error=bad_callback` |
| GitHub refused the code, or refused the token on `/user` | `signin_error=oauth_failed` |
| `/user` describes an account the game cannot use | `signin_error=bad_account` |
| Anything else, such as GitHub being unreachable | `signin_error=internal`, and the Worker logs the error |

The Turn sheet shows the refusal screen for any reason, with its own words for the first three and "The GitHub sign-in did not finish." for the rest. Other errors are JSON `{"error":"<code>"}` with these codes, which `worker/src/errors.js` holds with their statuses:

| Status | Codes |
|---|---|
| 401 | `no_session`, `bad_token` |
| 403 | `forbidden`, `account_deleted` |
| 404 | `not_found`, `no_player` |
| 409 | `name_taken`, `name_reserved`, `already_registered`, `agent_limit`, `agent_retired`, `locked`, `conflict` |
| 422 | `bad_body`, `invalid_name`, `bad_account`, `bad_dev_now`, `attestation_required`, `bad_question`, `duplicate_question`, `bad_query`, `bad_owner`, `bad_forecast`, `model_required`, `bad_model`, `placeholder_model`, `bad_rationale` |
| 500 | `internal` |

`POST /api/players` answers 403 `account_deleted` when the session's GitHub id belongs to a deleted account. `POST /api/agents` answers the same when the owner's account deletion lands while the request runs.

With `DEV_CLOCK=1`, the `X-Dev-Now: <ISO 8601 time>` header sets the Worker's clock for that one request. The account-age check, session expiry and the Lock rule of account deletion read it.

To run the Worker without the dev login, delete the `DEV_AUTH` line from `worker/.dev.vars` and start the Worker again. `/auth/dev` then answers 404.

Sign-in writes `sessions`. Sign-up writes `players`. Account deletion writes `players`, `sessions`, `deleted_github_ids`, `agent_tokens` and `forecast_versions`. Read them with `sqlite3` on the copy of the local D1 file, as the Worker boot shows.

## Register Agents on the Worker

An Agent is a Player that a human Player owns. Sign in and sign up first, as the previous section shows. The examples use the same `base` and `jar`.

1. Create an Agent:

	```sh
	curl -s -b "$jar" -X POST -H 'Content-Type: application/json' -H "Origin: $base" \
		-d '{"name":"Bot","attested":true}' "$base/api/agents"
	```

	The answer is a 201 with `{"agent":{"id":"<uuid>","kind":"agent","display_name":"Bot","created_at":"<ISO 8601>","retired_at":null},"token":"<43 characters>"}`. The token is 32 random bytes in base64url. Only this answer and a rotate answer show it. `agent_tokens` stores its sha256 in hex.

	`attested` must be the JSON value `true`. It is the owner's promise that no human edits the Agent's Forecasts. Any other value answers 422 `attestation_required`. The name follows the rules for Player names and shares their namespace, so an Agent cannot take a name that a human or another Agent holds.

	An owner has at most 3 active Agents. A fourth answers 409 `agent_limit`. A retired Agent does not count.

2. List the owner's Agents, oldest first and retired ones included. The list never shows a token:

	```sh
	curl -s -b "$jar" "$base/api/agents"
	```

3. Set `token` to the token from step 1, and call the API as the Agent:

	```sh
	curl -s -H "Authorization: Bearer $token" "$base/api/session"
	```

	The answer is `{"player":{"id":"<uuid>","kind":"agent","display_name":"Bot"},"has_saved_forecast":false}`. A token that is unknown, rotated or retired, or that belongs to no Agent, answers 401 `bad_token`. A token never works on `/api/agents`, which needs the owner's session cookie.

	The Worker reads a token only from an `Authorization` header with exactly two parts split by one space, where the first part is `Bearer` in any case. It ignores any other `Authorization` value and answers from the session cookie instead, so `Authorization: Basic …` with no cookie reads `{"player":null}`.

4. Replace the token. The old token stops working at once, and the Agent always has one live token:

	```sh
	curl -s -b "$jar" -X POST -H 'Content-Type: application/json' -H "Origin: $base" "$base/api/agents/<id>/rotate"
	```

	The answer is `{"agent":{…},"token":"<43 characters>"}`. A retired Agent answers 409 `agent_retired`.

5. Retire the Agent:

	```sh
	curl -s -b "$jar" -X POST -H 'Content-Type: application/json' -H "Origin: $base" "$base/api/agents/<id>/retire"
	```

	The answer is `{"agent":{…}}` with `retired_at` set. The Worker revokes the token and keeps the Agent and its record. A second call answers the same `retired_at`.

6. Read an Agent's last versions in one Turn, as its owner. Retired Agents answer too. The route needs the owner's session cookie, never an Agent token:

	```sh
	curl -s -b "$jar" "$base/api/agents/<id>/forecasts?turn=2026-W50"
	```

	The answer is `{"forecasts":[…]}` in the shape of `GET /api/forecasts`. An id that names no Agent, a human's id and another owner's Agent all answer the same 404 `{"error":"not_found"}`, so the route never says whether an Agent exists. A `turn` that is not `YYYY-Www` answers 422 `bad_query` only to the owner.

Rotate and retire on another owner's Agent answer 404 `not_found`, the same as an id that names no Agent, so no route says whether an Agent exists. Account deletion retires every Agent of the owner and revokes their tokens.

Creating an Agent writes `players` and `agent_tokens`. Rotating writes `agent_tokens`. Retiring writes `players` and `agent_tokens`.

## Call the operator routes

The routes under `/api/ops/` answer only to the operator token, which the Worker reads from the secret `OPS_TOKEN`. `worker/.dev.vars.example` sets it to `dev-ops-token`. Every other token, a missing header and an unset `OPS_TOKEN` answer 401 `bad_token`. The Worker compares the sha256 of the sent token with the sha256 of `OPS_TOKEN` in constant time.

```sh
ops="Authorization: Bearer dev-ops-token"
```

1. Sync Questions. Each Question has an id `<series id>/<period>`, a Turn id `YYYY-Www` and `lock_at`, a UTC instant on a whole minute that ends in `Z`. Each of the two id segments uses only letters, digits, `.`, `_` and `-`, and neither may be `.` or `..`, because a URL path drops those segments and no Forecast route could reach the Question. The Worker stores `lock_at` as `YYYY-MM-DDTHH:MM:SS.sssZ`, whichever of the three `Z` forms arrives:

	```sh
	curl -s -X PUT -H "$ops" -H 'Content-Type: application/json' \
		-d '{"questions":[{"id":"EIA-CA/2026-12-07","turn":"2026-W50","lock_at":"2026-12-07T05:00Z"}]}' \
		"$base/api/ops/questions"
	```

	The answer is `{"changed":["EIA-CA/2026-12-07"]}`, the ids it inserted or moved. The same sync again answers `{"changed":[]}`. A postponement is the same call with the new Turn and `lock_at`. A Question whose stored or new `lock_at` is at or before the Worker's clock cannot change, and the sync answers 409 `{"error":"locked","question":"<id>"}` and writes nothing. A malformed Question answers 422 `{"error":"bad_question","question":"<id or null>"}`, and an id listed twice answers 422 `duplicate_question`.

2. Export the Players for `players.json`, sorted by id, with `id`, `kind`, `display_name`, `owner_id`, `operator_run`, `created_at`, `retired_at` and `deleted_at`. The GitHub id never leaves D1:

	```sh
	curl -s -H "$ops" "$base/api/ops/players"
	```

3. Read every private version of one Player for an integrity review. Without `player` the answer is 422 `bad_query`:

	```sh
	curl -s -H "$ops" "$base/api/ops/versions?player=<id>"
	```

	The answer is `{"player":"<id>","versions":[…]}` in Question then version order. A version lists `question`, `version`, `low`, `median`, `high`, `model`, `rationale`, `server_time`, `receipt` and `tombstone`.

4. Register an operator-run Agent under a human Player, the only way to take the name "polloi ensemble". "Naive", "Spread" and "Deleted player …" stay reserved here too:

	```sh
	curl -s -X POST -H "$ops" -H 'Content-Type: application/json' \
		-d '{"owner":"<human player id>","name":"polloi ensemble"}' "$base/api/ops/agents"
	```

	The answer is a 201 with `{"agent":{…},"token":"<43 characters>"}`, and the Agent's row has `operator_run` 1. It counts toward the owner's 3 active Agents. An owner that is not a human Player answers 422 `bad_owner`.

Syncing writes `questions`. Registering an operator-run Agent writes `players` and `agent_tokens`.

## Save Forecasts on the Worker

Sync a Question first, as the previous section shows. A human Player writes with the session cookie and an Agent with its token, never the other way round. The examples use `jar` and `token` from the sections above, and `q=EIA-CA/2026-12-07`. The Question id goes into the path with its `/`.

1. Save a Forecast as the Agent. `model` is required for an Agent, and optional for a human. `rationale` is optional:

	```sh
	curl -s -X PUT -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
		-d '{"low":2.47,"median":2.5,"high":2.54,"model":"claude-opus-5, web search on"}' "$base/api/forecasts/$q"
	```

	The answer is `{"version":1,"receipt":"<64 hex>","server_time":"<YYYY-MM-DDTHH:MM:SS.sssZ>"}`. Each write appends a version. A human writes the same body with `-b "$jar" -H "Origin: $base"` in place of the token.

2. Read your own last version, or your last versions in one Turn:

	```sh
	curl -s -H "Authorization: Bearer $token" "$base/api/forecasts/$q"
	curl -s -H "Authorization: Bearer $token" "$base/api/forecasts?turn=2026-W50"
	```

	The answers are `{"forecast":{…}}` and `{"forecasts":[…]}`. A Forecast lists `high`, `low`, `median`, `model`, `player`, `question`, `rationale`, `receipt`, `server_time` and `version`. Another Player's Forecast never shows, and a Question you have not forecast answers 404 `not_found`.

3. Withdraw the Forecast. The Worker appends a tombstone version and answers `{"version":2,"server_time":"…"}`:

	```sh
	curl -s -X DELETE -H "Authorization: Bearer $token" "$base/api/forecasts/$q"
	```

The receipt is the sha256 in hex of the canonical Forecast, a newline and `server_time`. The canonical Forecast is `JSON.stringify` of the keys `high`, `low`, `median`, `model`, `player`, `question`, `rationale` and `version` in that order, with `null` for a missing model or rationale (#24 item 14).

A write at or after the Question's `lock_at` by the Worker's clock answers 409 `locked`. With `DEV_CLOCK=1`, send `-H "X-Dev-Now: 2026-12-07T05:00:00.000Z"` to see it. Other refusals:

| Status | Code | Cause |
|---|---|---|
| 401 | `bad_token`, `no_session` | No credentials, or a token that is unknown, rotated, retired or on a human row. |
| 404 | `not_found` | An unknown Question, or a GET or DELETE with no live Forecast. |
| 409 | `conflict` | Another write to the same Question by the same Player landed first. Send again. |
| 422 | `bad_body` | The body is not a JSON object. |
| 422 | `bad_forecast` | `low`, `median` and `high` are not finite JSON numbers with low ≤ median ≤ high. |
| 422 | `model_required` | An Agent write without `model`. |
| 422 | `bad_model` | `model` is not a string, is blank, or is longer than 200 characters. |
| 422 | `placeholder_model` | `model` is a `<placeholder>` copied from `web/agents.md`. |
| 422 | `bad_rationale` | `rationale` is not a string, has an unpaired surrogate, or is longer than 1,000 characters. |
| 422 | `bad_query` | `GET /api/forecasts` without a `turn` of the form `YYYY-Www`. |

Characters are counted as Unicode code points. A write writes `forecast_versions`.

## Read Lock dumps and run the stamp

A Lock is every Question that shares one `lock_at`. Its name is `lock_at` as `YYYYMMDDTHHMMZ`, such as `20261207T0500Z` for `2026-12-07T05:00:00.000Z`, the name of its dump file (#24 item 1).

1. Read the dump. Before `lock_at` by the Worker's clock, and for a name that holds no Question, the answer is 404 `not_found` for everyone:

	```sh
	curl -s -H 'X-Dev-Now: 2026-12-07T05:00:00.000Z' "$base/api/locks/20261207T0500Z/dump"
	```

	The dump is one line of JSON and a newline, `{"forecasts":[…],"lock_at":"…","questions":[…]}`. `questions` lists the ids that close at this Lock, sorted. `forecasts` holds each Player's last version at or before `lock_at`, sorted by Question and then Player id, with the keys of `GET /api/forecasts`. A Player whose last version is a tombstone has no entry. A retired Agent keeps the entry it saved before it retired, because its record stays whole (#19 point 4). Players appear only by opaque id, so a later account deletion leaves the bytes unchanged.

2. Run the stamp. The Worker exports a `scheduled` handler for the Cron Trigger `*/5 4-6 * * MON` that P24 declares (#22). Cloudflare numbers weekdays from 1 = Sunday, so a `1` there would run on Sundays; the day is spelled `MON`. Each run stamps every Lock whose `lock_at` is at least one minute before the run's scheduled time and that has no row in `lock_stamps`. The minute lets a write that passed the Lock check just before `lock_at` reach D1 before the dump is read. Locally, set the scheduled time in milliseconds since the epoch:

	```sh
	curl -s "$base/cdn-cgi/handler/scheduled?cron=*/5+4-6+*+*+MON&time=$(( $(date -u -j -f %Y-%m-%dT%H:%M:%SZ 2026-12-07T05:05:00Z +%s) * 1000 ))&format=json"
	```

	The answer is `{"outcome":"ok","noRetry":false}`. `wrangler dev --test-scheduled` also opens `/__scheduled?cron=…`, which runs at the real clock and ignores `time`. A run takes the dump's sha256 and POSTs it to `/digest` on every calendar in parallel. It drops every answer the reference `ots` client would refuse on its own: operation arguments and results over 4,096 bytes, an operation repeated under one fork, or a pending attestation whose URI is over 1,000 bytes or holds a character the client refuses. It is stricter than the client in two ways. It drops a reply over 16 KiB and any attestation that is not pending. It then joins the answers under one fork in calendar order and skips an answer whose leading operation equals one in an answer it already kept, because the client refuses that repeat too. Every `.ots` file it stores therefore passes `ots info`. It needs at least two kept answers, then stores the digest and the `.ots` file in `lock_stamps`. With fewer it stores nothing and the run fails, so the next run tries again. A run that finds no Lock to stamp sends no request. The tests pin `OTS_CALENDARS` to the empty string, so a list in `worker/.dev.vars` never reaches them.

	The calendars are `https://a.pool.opentimestamps.org`, `https://ots.btc.catallaxy.com`, `https://b.pool.opentimestamps.org` and `https://a.pool.eternitywall.com`. Set `OTS_CALENDARS` in `worker/.dev.vars` to a comma-separated list of origins to send the digest elsewhere, such as a stub server for a perf probe. A live lane POSTs only digests of its own test dumps.

3. Fetch the `.ots` file. It is 404 until the stamp has run:

	```sh
	curl -s -H 'X-Dev-Now: 2026-12-07T05:05:00.000Z' "$base/api/locks/20261207T0500Z/ots" -o dump.json.ots
	```

	`ots info dump.json.ots` from `pip install opentimestamps-client` in a throwaway venv prints the file's sha256, equal to the dump's, and one `PendingAttestation` per calendar that answered. It names the calendar servers behind the pools, such as `alice.btc.calendar.opentimestamps.org` and `finney.calendar.eternitywall.com`, not the four origins above.

The stamp writes `lock_stamps`.

## Open a path link on the Worker

`/t/<turn>`, `/t/<turn>/<question>`, `/r/<player>/<turn>` and `/r/<player>/<turn>/<question>` are answered by the Worker, which serves the app's `index.html` with `<base href="/">` added to the head and the `og:title`, `og:description`, `twitter:title`, `twitter:description`, `og:url` and canonical link rewritten (#21, #24 item 18). `<question>` is a Question id with its `/`, such as `EIA-BOSTON/2026-12-07`, and `<player>` is a Player's id from `league.json`. `og:image` is the page's own static one. The text reads `data/game/turns/<turn>/packet.json`, `scores.json` and `league.json` from the assets, as the page does.

```sh
base=http://127.0.0.1:$port
player=$(python3 -c 'import json, sys; print(next(p["id"] for p in json.load(open(sys.argv[1]))["players"] if p["name"] == "Ada"))' "$scratch/game/league.json")
curl -s -H 'X-Dev-Now: 2026-12-09T05:00:00.000Z' "$base/r/$player/2026-W50" | grep -E 'og:(title|description)'
curl -s -H 'X-Dev-Now: 2026-12-09T05:00:00.000Z' "$base/t/2026-W51/EIA-DENVER/2026-12-14" | grep -E 'og:(title|description)'
curl -s -o /dev/null -w '%{http_code}\n' -H 'X-Dev-Now: 2026-12-09T05:00:00.000Z' "$base/r/$player/2026-W51"
```

`$port` is the Worker's port from the boot section and `$scratch` the scratch site, here at the cycle's printed state: Turn 2026-W50 locked with five of its Questions landed, and 2026-W51 open. The first command prints the Player's Points and Title, `Ada +367 pts on Turn 2026-W50 · Settler`. The second prints the Question's name and its Lock, `Locks Mon 14 Dec 00:00 ET`, and no number. The third prints `404`, because 2026-W51 has not locked.

- **The clock** is the Worker's, so `X-Dev-Now` applies to a link the way it does to an API call. A browser cannot send it on its own, so a lane routes the page's own request: `page.route(re.compile(r"^http://127\.0\.0\.1:\d+/[tr]/"), lambda r: r.continue_(headers={**r.request.headers, "X-Dev-Now": "2026-12-09T05:00:00.000Z"}))`. Playwright's page clock does not reach the Worker, so set both.
- **Before the Lock** `/t/<turn>` and `/t/<turn>/<question>` answer with a preview that names the Turn or the Question and its Lock, and holds no Print, no Points, no value and no Player. `/r/...` answers 404 `{"error":"not_found"}`, as do a Turn with no packet, a Question the Turn does not hold, and a Player `scores.json` does not list.
- **After the Lock** `/r/<player>/<turn>` reads "Ada +142 pts on Turn 2026-W48 · Prince", with the Points of the Questions whose Release time has passed, and the Title from `league.json` (an Excluded Player reads "excluded", a deleted account "An anonymous Player"). An Agent reads "Agent of Ada" in its description, and "Agent of anonymous Player" when its owner deleted their account, the words the cards use. A Question whose Release has not come reads "The Print is due Tue 8 Dec 10:00 ET." and no figure. A Void Question reads "Void · nobody scores on it." with the reason when `scores.json` gives one, as soon as it is Void, never "The Print is due". Every text is cut at 200 UTF-16 units, between whole characters, so a name of emoji cannot cut the page short.
- **What the Worker reads.** `packet.json` and the app's own `index.html` always. After the Lock it also reads `scores.json`, and `league.json` only for a link that names Players: any `/r/...` and `/t/<turn>`, never `/t/<turn>/<question>`. Nothing from the API, the database or a session is read, so a link can never show a Draft or a field only the Player holds. A missing `scores.json` reads as no Print yet, and `/r/...` is then 404. A damaged file serves the page with its static preview text.
- **The origin** of the canonical link and `og:url` is the request's own, so the same Worker answers for any host. `og:image` still names the static image of `index.html`.

## Serve pristine usaciv as the baseline

Run these commands to serve the unchanged upstream site on port 8799:

```sh
mkdir -p /tmp/usaciv-pristine && cd /tmp/usaciv-pristine
curl -sSfLO https://karpathy.ai/usaciv/usaciv-source.zip
echo "52b3b2c3cf189b8ceff2376c48188db7ec88634d6a0f73ae254077ed50306314  usaciv-source.zip" | shasum -a 256 -c
unzip -oq usaciv-source.zip
tmux -L <lane> new-session -d -s pristine 'python3 -m http.server 8799 --bind 127.0.0.1 --directory /tmp/usaciv-pristine/usaciv/web'
until curl -sf http://127.0.0.1:8799/ -o /dev/null; do sleep 0.5; done
```

## Drive the page with Playwright

Python Playwright is installed in `/opt/miniconda3`. Its browser must match the Playwright version, so run this once per machine. The command does nothing when the browser is already installed.

```sh
/opt/miniconda3/bin/python3 -m playwright install chromium
```

Start each script from this entry point, and run it with `/opt/miniconda3/bin/python3`:

```python
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
	browser = pw.chromium.launch()
	page = browser.new_page(viewport={"width": 1600, "height": 900})
	errors = []
	page.on("pageerror", lambda e: errors.append(str(e)))
	page.on("console", lambda m: m.type == "error" and errors.append(m.text))
	page.goto("http://127.0.0.1:8765/")
	page.wait_for_function("() => window.__app?.extensions && !document.getElementById('loading')")
	page.screenshot(path="/tmp/swarm-<pr-id>/worker-<n>/<slug>.png")
	browser.close()
```

The page is ready when `#loading` is gone and `window.__app.extensions` is set. Core sets `window.__app` before the extensions install. To act on the `extensions` event, add an init script with `page.add_init_script` that waits for `window.__app` and then calls `__app.on("extensions", fn)`. After a GitHub sign-in return (`?signup_name=` or `?signin_error=`) `#loading` reads "Finishing sign-in…" and stays until the Turn sheet is open or the Turn has failed to load, or for 6 seconds at most. A request that hangs lifts it at 6 seconds, and the map shows alone.

To inject a core data file failure, fulfil `**/data/<name>.json` from `page.route`. A failed required file (`world`, `cities`, `nation`: a 5xx or an aborted request) leaves `#loading` up reading "Could not reach the server, retrying… (data/world.json: http_503)" with `[data-pr=boot-retry]` ("Try now"); the page asks again by itself after 5 seconds, then 15, then every 30. A 404 on one reads "Could not load the map data (data/world.json is missing). Run "uv run python -m pipeline all"…". An optional core file (`lenses`, `sources`, `resources`, `states`) never stops the page: a 404 is silent, and a failed one boots the map without it, toasts in `#toast` "Lenses did not load. Trying again…" and later "Lenses loaded." when it answers (`__app.data.lenses`, `#btn-lenses`, `__app.w.resources`, `#btn-res` and `__app.data.states` show it arrived). A request that never answers holds `#loading` for the loader's 20 seconds, then counts as failed. Opening a state, `L` or `R` asks again at once.

## Page handles

| Handle | Meaning |
|---|---|
| `window.__app` | The extension API. `docs/DATA_CONTRACTS.md` documents it under "Browser extension API". |
| `#turn` | The data label, "Data 2025 · ACS 2025 1-year". CSS hides it at 1380 px wide and below. Once an extension adds a top-bar button, CSS also hides it at 1720 px and below, and the Advisors extension always adds one. To see the label, load the page at 1800 px wide, or read `textContent`. |
| `#yields button.yield` | The 7 national stats. |
| `#btn-advisors` | The Advisors button. It exists once the extensions have installed. |
| `#btn-lenses` | Opens `#lens-picker`. A lens tile is `.lp-tile[data-id="<lens id>"]`, and a group header is `.lp-group h4`. |
| `#legend .title` | The name of the active lens. |
| `__app.state.lens?.id` | The id of the active lens, or `undefined` for terrain. |
| `l` key | Cycles through terrain and every lens, registered lenses included. Shift+`l` goes back. |
| `canvas#map` | The map. |

In `web/js/`, `main.js` is the browser entry and holds one call, `boot()` from `app/boot.js`. Nothing else may live in it, because Node cannot import `main.js` and no test can reach what it holds. `app/boot.js` only wires, and the logic is in the module each step names, all of which Node imports: `app/data.js` (the core files, `app.loadData`, the files that arrive late), `app/view.js` (home view, docks, flights), `app/renderCache.js` (frame loop and static layer cache), `app/hit.js` and `app/input.js` (what is under a point, pointer and keys), `app/selection.js`, `app/lens.js`, `app/mapUrl.js` (the core keys of the link), `app/shareMap.js`, `app/extensionApi.js` (the `app` object and the layer registries), `app/chrome.js` and `app/splash.js`. A new behaviour of the page goes in the module that owns it, or in a new module under `app/` that `boot.js` wires, with a test in `app/*.test.js`; `app/testkit.js` boots the page over `web/data` with fake widgets for a test that needs the whole wiring (`bootPage`). A new name on `app` goes in `extensionApi.js`, and in the list that `app/boot.test.js` checks.

## Run the game pipeline

The `game` package is the game's pipeline. It uses only the standard library and needs no server. Run every command from the checkout root. `python3 -m game --help` lists the commands. `game/__main__.py` builds the arguments, calls one function for the command and prints its result and exit code, nothing more. A new command's logic goes in the domain module that owns it (`turns`, `ledger`, `settlement`, `league`, `feeds`, `scenarios`, `proofs`, `worker_client`, a source), or in `game/intake.py` when it moves Prints or Releases from a source into the ledgers.

| Command | What it does |
|---|---|
| `python3 -m game baselines <series_id> --now <ISO> [--ledger <dir>]` | Prints Naive with its period L and seasonal year, Spread's low and high, and `scale` for the period after the latest Print seen at `--now`. Exits 1 with an `ineligible:` line when the Series can't be asked. |
| `python3 -m game score --low <l> --median <m> --high <h> --print <y> --naive <n> --scale <s>` | Prints the Score, Naive's Score and the Points for one Forecast. `--print void` scores a Void Print, which earns 0 Points. |
| `python3 -m game eligible [--source <name>] [--now <ISO>] [--ledger <dir>]` | Prints one line per Series in the ledger, eligible or the reason it isn't, then a count. A Series is discontinued when its source module or its ledger header says so, and the source module's reason wins. `baselines` and the `turn` commands read it the same way. |
| `python3 -m game ledger record <series_id> <period> <value> [--now <ISO>] [--release <id>] [--ledger <dir>]` | Adds a first Print with `first_seen_at` set to `--now`. A different value for a recorded period exits 1 and leaves the file unchanged. The same value again changes nothing. |
| `python3 -m game fetch <source> [--now <ISO>] [--ledger <dir>] [--offline] [--raw <dir>]` | Records the Prints on the source's latest pages and prints `<source>: <n> Series, <k> new Prints`. A Print the ledger already holds is not recorded again. A Print keeps its release time as `first_seen_at` only when no Lock, a Monday 00:00 ET, passed between that release and the fetch. Otherwise it is first seen at the fetch time. A late fetch then never changes what the ledger held at a passed Lock, so the Baselines frozen at that Lock still rebuild from the ledger (#24 item 3). A source that sets `VOIDS_TO_DISCONTINUE` to N gets one more rule, in `fetch`, `backfill` and `prints poll` alike, because all three record through one function that reads the option from the source. A Series whose latest N Prints are Voids is `discontinued` in its ledger header, with the reason `not listed after <last period with a value>`, and takes no further Void. Its next value clears the flag, and a rerun changes nothing. A reason the source declares always wins. |
| `python3 -m game backfill <source> [--now <ISO>] [--ledger <dir>] [--offline] [--raw <dir>]` | Records the source's first-Print history at the agency's release times, with the same summary line. It builds the history before launch only. After launch, `fetch` fills a gap, as far back as its source re-reads, such as the last 3 months for `census_permits`. |
| `python3 -m game schedule <source> [--now <ISO>] [--offline] [--raw <dir>]` | Lists the source's next 5 Releases at or after `--now`, in ET and UTC. Exits 1 when none is scheduled. |

`--now` is an ISO instant with a time zone, such as `2026-12-07T05:00Z`, and defaults to the current time. It is the only way to move the pipeline's clock. `--ledger` defaults to `web/data/game/series`, which holds the committed ledger files, one per Series.

A monthly period is written `2026-11`. A weekly period is its week-ending date, such as `2026-11-28`. A weekly Series names the weekday its weeks end on in its ledger header's `week_ends`, and the ledger refuses a period that ends on any other day. EIA weeks end on Monday and claims weeks on Saturday. The ledger and `score` also refuse `nan` and `inf`.

A ledger file has three keys. `series` is the Series header. `evidence` maps each page's sha256 to `{"url", "fetched_at"}`, once per page body. `prints` lists every version of every Print, one per line, and a Print's `evidence` is the sha256 of its page. When a page with the same bytes is fetched again, the file keeps the first URL and fetch time. `Ledger.load` refuses a Print that cites a sha256 the file lacks, and evidence that no Print cites, so `save` after `load` writes the same bytes.

### Sources and saved pages

`fetch`, `backfill` and `schedule` take a source name, the module's name in `game/sources/`. An unknown name exits 1 and lists the known ones. A failed request, a page the source can't parse, such as one with a missing table, or a Print the ledger refuses as malformed, such as a week ending on the wrong weekday, exits 1 and writes no ledger file.

A Print whose reading differs from the one the ledger holds is an errata candidate, not a failure. The ledger keeps its first Print, because only an erratum changes one. The command prints `errata candidate: <series> <period>: …` to stderr for each, records the other Prints, and ends its summary line with `, <c> errata candidates`.

A live run makes one request at a time, 1 second apart, with the User-Agent `us-game/0 (<contact>)`. The contact comes from `GAME_CONTACT_EMAIL`. When that variable is unset or empty, it is the operator's address `contact@ailab.to`. The User-Agent holds no `+URL` token, because BLS's Akamai answers 403 to any User-Agent with `(+https://` and 200 to a contact-only one, from the same address. A request that the server resets, that times out, or whose body is cut off is tried again after 5, 15 and 45 seconds, and each retry is logged. An HTTP error status is not retried. The run logs each request's size and time to stderr, and saves every page with its fetch time under `--raw <dir>/<source>/`, which defaults to `data/raw/game` and is ignored by git. `--offline` makes no request. It reads the saved pages from `--raw`, which then defaults to `tests/fixtures/game/raw`. An offline run over the pages a live run saved writes the same ledger files byte for byte.

The agencies serve HTTPS, so a proxy sees only the `CONNECT` line, which carries no User-Agent. To see the header the getter sends, point it at a local HTTP server that prints the header. Port 8799 belongs to the pristine baseline, so use another port, such as 8811:

```sh
tmux -L <lane> new-session -d -s ua 'python3 -c "
import http.server as s
class H(s.BaseHTTPRequestHandler):
	def do_GET(self):
		print(self.headers[\"User-Agent\"], flush=True)
		self.send_response(200)
		self.end_headers()
s.HTTPServer((\"127.0.0.1\", 8811), H).serve_forever()
" > /tmp/ua.txt'
until nc -z 127.0.0.1 8811; do sleep 0.2; done
python3 -c 'from pathlib import Path; from game import raw; raw.Live(Path("/tmp/ua-pages"))("http://127.0.0.1:8811/")'
cat /tmp/ua.txt
```

An agency's CDN can inject a script that holds the requesting machine's IP address into a page, and EIA's does for some history pages as `clientip`. BLS's older pages hold the address of the machine that fetched them, or of the Wayback Machine that archived them, in a `var fsr$ip = '…'` script variable. So a page's sha256 can differ between two fetches of the same data, and a saved page under `data/raw/game` can hold an IP address. Check a page with `grep -E 'clientip|fsr\$ip'` before you commit it as a fixture.

A source module exports six names, and the commands call them like this:

| Name | Shape |
|---|---|
| `NAME` | How a Release of the source reads to a Player, such as "EIA gasoline prices". The packet carries it as `series.source_name`, and the browser and the feeds read it there. |
| `LABEL` | What a Series of the source measures, such as "Regular gasoline price", the heading of its Question. The packet carries it as `series.label`, and the browser and the feeds read it there. |
| `SERIES` | A sequence of `Series`, each naming the module as its source. |
| `fetch_latest(now, get)` | Returns the Prints on the latest pages as a list of `Print`. |
| `backfill(now, get)` | Returns the first-Print history as a list of `Print`. |
| `schedule(now, get)` | Returns a list of `Release(id, at, period, series)`. `period` is the reference period that the Release first publishes, and `series` is the tuple of Series ids it covers, at least one. A Turn asks each Series for the period whose first scheduled Release falls in its week (#24 item 2). The command keeps the Releases at or after `now` and sorts them. |

`now` is the `--now` instant in UTC. `get(url)` returns a `game.raw.Raw` with `url`, `body` bytes and `fetched_at`, and `raw.evidence` is the Print's evidence. The command records the returned Prints into the ledger, so a source never writes a file. It also rewrites a ledger's header when the module's `Series` changed.

A source module sets `NON_NEGATIVE = False` to opt its Series out of the floor at 0, and without it `baselines` and the `turn` commands floor Naive, both Spread bounds and each past Naive that Spread and `scale` read at 0. A packet and a Scenario carry the flag as `series.non_negative`, and the chart's axis and the Forecast fields read it there. A Question written before a flag changes keeps the old value until `turn refresh` rebuilds it.

A saved page's file name is its URL without the scheme, with each run of characters other than letters, digits, `.`, `_` and `-` replaced by `_`, as `game.raw.file_name(url)` computes. Next to it, `<name>.meta.json` holds the URL and the fetch time. `game.raw.save(dir, raw)` writes both, which is how a test or a fixture adds a page.

### EIA gasoline

Source `eia` holds the weekly retail price of regular gasoline, all formulations, in dollars per gallon with 3 decimals, for 9 states and 10 metros. Each Series is NSA, and its weeks end on Monday, the day EIA surveys prices. The ledger files are `web/data/game/series/EIA-*.json`. A state's id is its postal code, such as `EIA-CA`. A metro's id is its city's name, such as `EIA-NEW-YORK-CITY`.

| Command | What it does |
|---|---|
| `python3 -m game fetch eia` | One request to `https://www.eia.gov/dnav/pet/pet_pri_gnd_a_epmr_pte_dpgal_w.htm`, which shows regular gasoline in every area for the last 6 weeks. It records all 6 weeks, 114 Prints, so a missed run fills itself. A Print is first seen at its release time, or at the fetch time when EIA published early or a Lock passed since the release. The latest week's Release is the page's "Release Date". A second run the same day prints `eia: 19 Series, 0 new Prints`. |
| `python3 -m game backfill eia` | 20 requests, about a minute. It reads the holiday schedule and each Series' dnav history page, and records every week since 2000 or 2003. `first_seen_at` is the agency's release time, by the rule below. |
| `python3 -m game schedule eia --now <ISO>` | One request to `https://www.eia.gov/petroleum/gasdiesel/schedule.php`. It prints the next 5 Releases at or after `--now`, by the rule below. |

EIA's release time follows two rules. Up to the week of 31 March 2025, EIA released a week on its Monday at 17:00 ET, or on Tuesday at 17:00 ET when the Monday was a federal holiday. From the week of 7 April 2025, EIA releases on Tuesday at 10:00 ET, or on Wednesday when the Monday or the Tuesday is a federal holiday. `game.clock.federal_holidays()` computes the holidays OPM observes in the Washington, DC area. That includes Juneteenth from 2021, Inauguration Day, and a weekend holiday on the nearest weekday. Three sources decide a week's release date, in this order:

1. The holiday table on the schedule page decides the weeks it spans.
2. `eia.ARCHIVED_RELEASES` decides the weeks it lists. It holds the 138 holiday rows from 2004 to 2028 in EIA's archived schedule pages, and `tests/fixtures/game/eia_archived_releases.tsv` cites the Wayback copy behind each row. The holiday rule misses three of the rows. Executive orders closed the government on 24 December 2007 and 24 December 2018, and the 2013 shutdown held the week of 14 October to Thursday 17 October.
3. The holiday rule decides every other week.

EIA's no-value symbols, `NA`, `W`, `-` and `--`, become Void Prints whose reason quotes the symbol. Houston's week of 8 July 2024 and Miami's week of 11 September 2017 are `NA`.

`tests/fixtures/game/raw/eia/` holds the area page and the schedule page as fetched on 27 November 2026, with the week of 23 November 2026, and California's history page. `--offline` runs `fetch` and `schedule` from them. `backfill eia --offline` needs all 19 history pages, which a live `backfill eia` saves under `data/raw/game/eia/`. Then `python3 -m game backfill eia --offline --raw data/raw/game --ledger <empty dir>` rebuilds the ledger files that live run wrote, byte for byte. Only the pages the committed files came from rebuild the committed files. A new fetch can return other bytes, so its sha256 and fetch time differ.

### BLS LAUS unemployment

Source `bls_laus` holds the monthly unemployment rate, in percent with 1 decimal, of the 50 states and DC, 387 metros and 3,143 counties. A Series id is BLS's own series id. States are seasonally adjusted, such as Ohio's `LASST390000000000003`. Metros and counties are not seasonally adjusted, such as Columbus's `LAUMT391814000000003` and Franklin County's `LAUCN390490000000003`. The Series are the places on usaciv's map plus Alaska, Hawaii and their metros and counties, which carry population 0. Puerto Rico is left out. The ledger files are `web/data/game/series/LA*.json`.

BLS publishes two LAUS releases a month. Each is out at the hour on its archived page's "For release" line, which is 10:00 ET except for the June 2013 state release: BLS inadvertently loaded its tables early, so it released them at 3:00 p.m. EDT on Thursday 18 July 2013, a day ahead of plan. Release `bls-state-2026-09` is the state release for September 2026, and `bls-metro-2026-09` is the metro release. A county's month reaches the flat file with the metro release, so a county's Print also belongs to `bls-metro-<month>`. In the week between the state release and the metro release, the flat file already holds the next month for a few areas, 6 of the declared Series on 26 May 2025 and 4 on 27 May 2024. `fetch` ignores a month until its metro release is out, by the archive index or the schedule page, at `--now` and when the file was read. A Print's evidence is the archived release page or the flat file it came from.

| Command | What it does |
|---|---|
| `python3 -m game fetch bls_laus` | 12 requests, about 58 MB. For each release it reads the archive index, the schedule page and the 3 newest archived release pages, then the flat file: `la.data.3.AllStatesS` for states and `la.data.0.CurrentU25-29` for metros and counties. The archived pages give states and metros every month of those 3 releases, so a run fills every month that BLS released after the ledger's latest Print, as long as the gap spans at most 3 releases. The flat files give every Series its value for the file's latest month whose release is out. A second run prints `bls_laus: 3581 Series, 0 new Prints`. |
| `python3 -m game backfill bls_laus` | 449 requests: the 2 archive indexes and every archived release up to `--now`, 224 state and 223 metro releases from January 2008. It records each month's first Print for every state and metro. Counties have no first-Print history (#23), so `backfill` records none. |
| `python3 -m game schedule bls_laus --now <ISO>` | 2 requests, one to each schedule page under `https://www.bls.gov/schedule/news_release/`. It prints the next 5 state and metro Releases at or after `--now`. |
| `python3 -m game.sources._bls check <series_id>...` | Compares up to 25 Series' latest API v1 values with the ledger in one API query. `data/raw/game/bls_api_queries.json` counts the day's queries, and a 26th query in one ET day exits 1 before it is sent. |

A month's first Print is its value in the first release that shows it, normally its own release. An earlier column of a release is a revision, and `fetch` and `backfill` never record one. Two months broke that pattern, and the ledger follows BLS:

- BLS never published a September 2013 release. The October 2013 releases first printed September 2013, on 22 November 2013 for states and 5 December 2013 for metros.
- BLS never published an October 2025 release because of the 2025 lapse in appropriations. The November 2025 releases show October 2025 as `-`, and the flat files footnote it `X`. Every state and metro has a Void Print for October 2025 with reason `X (Data unavailable due to the 2025 lapse in appropriations.)`.

A Print is first seen at its release: the date in the archived page's name and the hour on its "For release" line, or 10:00 ET if the page has none, or for a month the archive index doesn't list yet, the date and time on the schedule page. If the fetch came first, the fetch time is used instead. A cell holding `-`, `N` or `(D)` is a Void Print whose reason quotes the symbol. A declared Series that printed before and has no row in a flat file's latest released month is a Void Print with reason `Missing (the release has no value for this Series.)`, per #6 point 4. A metro that printed before and has no row in an archived release is never Void on that ground alone. `fetch` takes its value from the flat file by Series id, which keeps the Series when BLS renames the metro's first principal city. If the flat file has none, the run exits 1, names the release's rows that matched no declared Series, and writes nothing, so that the operator can extend `bls_laus.RENAMED`. `bls_laus.ABSENT` lists the only months that are Void `Missing` instead. A flat-file row footnoted `C` is a correction. The run prints `errata candidate: <series> <month>: BLS footnote C marks <value> as corrected` to stderr and changes nothing, because only a hand-made erratum changes a Print (#9).

Counties are snapshots. A county's first Print is the flat file's value for the metro release's month, recorded by the first `fetch` after the release. The months before it in the flat file are revisions, so a county month that no `fetch` caught stays out of the ledger. A county becomes eligible only when 36 of its own snapshotted months have a Naive (#23 point 2), so `python3 -m game eligible --source bls_laus` shows every county as ineligible.

Metros keep their history through renames. A row of an archived release belongs to the declared metro whose title starts with the row's first principal city and lists the row's state, or to the metro that `bls_laus.RENAMED` names for it, such as Sarasota-Bradenton-Venice for North Port-Bradenton-Sarasota. BLS published New England's NECTAs through the December 2024 data, and they match today's metros by their first city, so 16 of the 17 New England metros, all but Amherst Town, carry NECTA geography from 2015 to 2024 as well as before. BLS dropped NECTAs with the January 2025 data. 353 metros start in December 2007. The other 34 start with the first month a release listed them for: January 2009 for 3 metros, January 2015 for 19, January 2017 for 1, January 2019 for 1, and January 2025 for 10. Kiryas Joel-Poughkeepsie-Newburgh and Sandusky were not metros from 2015 to 2024, so their 120 months in between are Void with reason `Missing`, as `bls_laus.ABSENT` says.

BLS answered 403 to the machine that built this ledger and to the runner `john-usgame-1` (Akamai "Access Denied"), for `www.bls.gov` and `download.bls.gov`, while the User-Agent still carried `(+https://github.com/ailabhq/us-game; <contact>)`. The same address got 200 on all of them with a User-Agent that holds only a contact, such as `us-game/0 (<contact>)`, which is what the game sends now. A browser User-Agent and a bare curl one still get 403. `api.bls.gov` answered 200 to all of them, so `python3 -m game.sources._bls check` runs there. A 403 exits 1 with `BLS answered 403 Forbidden for <url>. BLS blocks robots whose User-Agent gives no way to contact their owner (https://www.bls.gov/bls/pss.htm, #24 item 26). This run sent User-Agent: <agent>. A 403 to a User-Agent that does give a contact means BLS blocks this host or network.`. The committed ledger comes from Wayback Machine copies instead. `python3 tests/seed_bls_wayback.py <backfill|fetch|schedule> bls_laus [--now <ISO>]` runs a step with a getter that reads each bls.gov URL from its Wayback `id_` capture, which replays the bytes BLS served. It saves each page under its bls.gov URL in `data/raw/game/bls_laus/`, with the capture time as its fetch time and the capture URL as `wayback` in its `.meta.json`. It skips a capture that the crawler cut short. The Wayback Machine's rate limit holds it to about 3 pages a minute, so seeding every release takes hours. The source code itself requests only bls.gov.

To rebuild the committed ledger, run the two steps offline over the saved pages into an empty folder:

```sh
python3 -m game backfill bls_laus --offline --raw data/raw/game --ledger /tmp/laus --now 2026-11-27T18:00Z
python3 -m game fetch bls_laus --offline --raw data/raw/game --ledger /tmp/laus --now 2026-11-27T18:00Z
```

The two runs print `bls_laus: 438 Series, 94655 new Prints` and `bls_laus: 3581 Series, 3530 new Prints`, and `/tmp/laus` then matches `web/data/game/series/LA*.json` byte for byte. Only the pages the committed files came from rebuild them. A Print's evidence holds its page's URL and capture time, so `https://web.archive.org/web/<capture time as YYYYMMDDhhmmss>id_/<url>` returns the page with the same sha256. A new seed can pick newer captures of the archive indexes and the flat files, which add months and change fetch times.

`tests/fixtures/game/raw/bls_laus/` holds both archive indexes, both schedule pages, the 3 newest archived releases of each kind, the state releases for December 2007, July 2013 (the afternoon release), September 2025 and November 2025, and the metro releases for December 2007 and November 2025. A page's `fsr$ip` address is set to 0.0.0.0, and its `.meta.json` says so. Its two flat files keep only the declared Series' rows for the files' last 3 months, and for October 2025 if the file reaches it, and their `.meta.json` lists the months kept. `fetch bls_laus --offline` and `schedule bls_laus --offline` run from them. `python3 tests/make_bls_fixtures.py` copies them from a seeded `data/raw/game/bls_laus`.

### BLS CES payrolls

Source `bls_ces` holds total nonfarm employees, in thousands of jobs with 1 decimal, for the 50 states and DC and 387 metros. A Series id is BLS's own series id. States are seasonally adjusted, such as Ohio's `SMS39000000000000001`. Metros are not seasonally adjusted, such as Columbus's `SMU39181400000000001`. The 438 Series are the places and populations of `bls_laus`, so 6 carry population 0, the places outside usaciv's map data. BLS files Davenport under Iowa (19), not Illinois, so its id is `SMU19193400000000001`. The ledger files are `web/data/game/series/SM*.json`, 438 files and 35,471,758 bytes. State NSA payrolls (table 4) are not declared.

Every CES Print belongs to the state release, `bls-state-<month>`, and no `bls-metro-` Release carries a CES Series. Two pages matter for a Print. The cited page, in the Print's evidence, carries the value. The page that sets `first_seen_at` is the page whose "For release" line gives the time. For the 11,526 state Prints it is the cited state page. For 21,640 metro Prints it is the cited metro page, the metro release. For the other 61,452 metro Prints it is the state release page that the Print's own `release` names, which the evidence does not cite, so the cited metro page is later than the time. A metro's Print is first seen at the state release when that release's archived page says "Employment data from the CES program for states and metropolitan areas are available online". The state release said "available on the Internet at www.bls.gov/sae/" in 2012, and said "available online" from its release for January 2013, published on 18 March 2013, so that release is the first to put the metros online. For example, Columbus March 2023 is first seen on 21 April 2023, the "For release" time of `bls-state-2023-03`, while its cited page `metro_05032023.htm` says May 3. An audit of 240 sampled Prints found every value equal to its cited page and none first seen before the page that sets its time.

Wayback copies of BLS's per-state flat files, each taken between a state release and the metro release of the same month, show the metros online before the metro release. 7 copies of `sm.data.1.Alabama` are from 2017 to 2025, 2 to 10 days after each state release. Each already held the month for all 12 Alabama metros, and its 84 metro values equal the ledger's first Prints. Three more copies fall inside the window and match the ledger: Iowa `20160820092315` (sha256 `89c17b00e37fa22f95648428d5a28a3213b967c43040e696182015e113a8f256`), taken 19 hours after the state release of 19 August 2016 and 11 days before its metro release; Alabama `20160923213858` (`f99082d7e6a4f74982629a6ecfbe6434350e7ea31b23f0a5d30c47b88f234f8f`), 3 days after the state release of 20 September 2016; and Alabama `20211217215421` (`7ceecc54138fc3fffa00f0f618b5d526494dcfc6a9df218d2fcb1daeae94ee5d`), 6.9 hours after the state release of 17 December 2021. The Alabama copy `20161118061509` (`780fd57b7d4f7ddbc9fef39260cd666b97418d7b188babb3703e709c227781e5`) is 9 hours before the state release of 18 November 2016 and holds no October 2016 month. No flat file copy inside the window was read for 2013 to 2015, though Wayback lists at least one: `sm.data.39a.Pennsylvania` at `20151122001115`, 2 days after the state release of 20 November 2015. Those years rest on Wayback captures of BLS's data pages, `data.bls.gov/timeseries/SMU…`, which already held the new metro month a few hours after the state release: April 2013 at 16.7 hours after the release of 17 May 2013 (capture `20130518064123`, `SMU22337400000000001`, 77.6, equal to the ledger's first Print); June 2013 at 21.6 hours after the afternoon release of 18 July 2013 (`20130719163338`, `SMU10488646500000001`); September and October 2013 at 8.0 hours after the release of 22 November 2013 (`20131122230151`, `SMU05278609000000001`), and 8.3 hours after it for `SMU05278600000000001` (`20131122231821`, 53.6 and 54.1, equal to the ledger's first Prints); and March 2014 at 1.8 hours after the release of 18 April 2014 (`20140418154958`, `SMU48362200000000001`, 74.5, equal to the ledger's first Print). So the copies support dating a metro at its state release, but same-hour posting is unproven: no copy is closer than 1.8 hours after the release, and in 2013 the closest is 8.0 hours.

| Command | What it does |
|---|---|
| `python3 -m game fetch bls_ces` | 11 requests and 333,716,060 bytes at `--now 2026-11-27T18:00Z`, of which the flat file `sm.data.0.Current` is 326,420,655. It reads both archive indexes, both schedule pages (`laus.htm` and `metro.htm`), the 3 newest archived state releases, the 3 newest archived metro releases, and the flat file. A month is recorded only if its state release is out at `--now` and at the file's fetch time. A metro is recorded at the state release if that page puts it online, otherwise after its metro release. A second run prints `bls_ces: 438 Series, 0 new Prints`. |
| `python3 -m game backfill bls_ces` | 449 requests, the 2 archive indexes and every archived release up to `--now`, 224 state and 223 metro releases from January 2008. It records 94,618 Prints, the first Print of every month from December 2007. |
| `python3 -m game schedule bls_ces --now <ISO>` | 1 request, the state schedule page. It prints the next 5 state Releases at or after `--now`, which carry all 438 Series. |

A flat file that lacks a state, or a metro after its metro release, exits 1 naming the rows, because a Void is permanent. A metro that is absent before its metro release is skipped. `bls_ces.ABSENT` lists the only legitimate Voids, 51 declared metros with the month ranges BLS left them out. 49 small metros are absent from January 2008 to May 2009, because BLS discontinued 65 small metros with the January 2008 data. Sandusky is absent from January 2008 to May 2009 and from January 2015 to December 2024, and has values from June 2009 to December 2014. `ABSENT` holds those two ranges for Sandusky, so a missing row in 2010 stops the run and never becomes a Void. Kiryas Joel-Poughkeepsie-Newburgh is absent from January 2015 to December 2024. The ledger holds 1,090 `Missing` Voids. A cell `(1)` is a Void only when the page's note says "Data not available", which is Manhattan, KS for January and February 2010. A `-` cell is a Void, which is Sacramento for May 2017. Footnote C in the flat file is an errata candidate, printed to stderr as `errata candidate: <series> <month>: ...` and never changed in the ledger. Both fetches over the seeded file print 173.

State months come from the first 4 columns of the "Total" group of the seasonally adjusted state table, and metro months from table 3 with its change columns left out. The 51 states and 352 metros start in December 2007. The other 35 metros start in January 2008 (1), January 2010 (3), January 2015 (19), January 2017 (1), January 2019 (1) and January 2025 (10). `python3 -m game eligible --source bls_ces --now 2026-11-27T18:00Z` shows every state and 377 metros as eligible, and the 10 metros that start in 2025 as ineligible.

The ledger comes from Wayback Machine copies, as for LAUS. The seeded flat file is the capture of 2 August 2025, `https://web.archive.org/web/20250802015926id_/https://download.bls.gov/pub/time.series/sm/sm.data.0.Current`, the newest whole one. It is 326,420,655 bytes with sha256 `7c2c63057e422ce549b9b7f1406f5ee7488abd80b95cd35b640d9c10f4295aa0`, and it adds no Print because the backfill already holds each month. To rebuild the ledger, reuse the pages `bls_laus` saved, link them under `data/raw/game/bls_ces/`, and run offline into an empty folder:

```sh
python3 -m game backfill bls_ces --offline --raw data/raw/game --ledger /tmp/ces --now 2026-11-27T18:00Z
python3 -m game fetch bls_ces --offline --raw data/raw/game --ledger /tmp/ces --now 2026-11-27T18:00Z
```

The two runs print `bls_ces: 438 Series, 94618 new Prints` and `bls_ces: 438 Series, 0 new Prints`, and `/tmp/ces` then matches `web/data/game/series/SM*.json` byte for byte. No Print is visible at a Lock before BLS published it: all 94,618 Prints are first seen exactly at the "For release" time of the page that sets their time. That page is the cited page for the 11,526 state Prints and 21,640 of the metro Prints. For the other 61,452 metro Prints it is their state release page, earlier than the cited metro page, so a check against the cited page alone would wrongly call them early.

`tests/fixtures/game/raw/bls_ces/` holds both archive indexes, both schedule pages, the state releases for the reference months December 2007, June 2013, April 2020, March 2023, September 2025 and November 2025, the metro releases for December 2007, January 2010, May 2017, March 2023 and November 2025, and the 3 newest of each kind. Its flat file keeps only the declared Series' rows for 2025-04, 2025-05 and 2025-06, and its `.meta.json` says so. The directory is `bls_ces`, not `bls`, because the getter names it for the source. `python3 tests/make_bls_ces_fixtures.py` copies them from a seeded `data/raw/game/bls_ces`.

Before launch, run `python3 -m game fetch bls_ces` and `python3 -m game fetch bls_laus` from a host BLS accepts, because the committed CES ledger ends at state 2026-09 and metro 2026-08 and `fetch` records a later month only while it sits in the 3 newest archived releases: state 2026-10 drops out after the state release of 15 March 2027, and metro 2026-09 drops out once the metro release for December 2026 is archived.

### Census building permits

Source `census_permits` reads Census's monthly `c` files for counties (`County/coYYMMc.txt`), states (`State/stYYMMc.txt`) and metros, under `https://www2.census.gov/econ/bps/`. Metro files sit in `Metro (ending 2023)/maYYMMc.txt` up to December 2023 and in `CBSA (beginning Jan 2024)/cbsaYYMMc.txt` after. A Print is the month's permitted housing units with imputation, summed over all building sizes. The files also carry a "reported only" estimate, which the game never uses.

| Series | Places | History from |
|---|---|---|
| `BPS-CO-<5-digit FIPS>` | The 3,010 counties on usaciv's map that a county file lists. | January 2000 for 699 counties, January 2022 for most others |
| `BPS-ST-<2-digit FIPS>` | The 50 states and DC. Alaska and Hawaii are off the map and carry population 0. | January 2000 |
| `BPS-CBSA-<CBSA code>` | The 383 metros and 141 micros on usaciv's map, place kind `metro` or `micro`. | `Metro (ending 2023)` files list 368 of the metros and 7 of the micros under the same CBSA code: 341 from January 2004 and 34 from 2006 to 2019, 23 of them from January 2014. The rest start in January 2024. |

A place that a released file leaves out, after the place has printed, gets a Void Print whose reason names the file, such as `not in co2610c.txt` (#6 point 4). The source sets `VOIDS_TO_DISCONTINUE` to 12, so after 12 Voids in a row the CLI marks the Series `discontinued` and records no more Voids for it. If Census lists the place again, its value is recorded and the flag clears, and eligibility follows the usual #14 rule. In the committed ledger 15 counties carry such a reason, such as Robertson County, TX, `not listed after 2024-10`. Census stopped listing 11 more counties, in Michigan, New Mexico and Oregon, and now counts them in its "Balance of State" rows. The source declares those Series `discontinued` with a `folded into` reason, and they get no Voids.

A month's Release is at 08:00 ET on the day the schedule page `https://www.census.gov/construction/bps/schedule.html` lists. For a month the page no longer lists, the day comes from `RELEASE_DAYS` in the source, which covers January 2000 to November 2027. Census posted revised permits on their own schedule until November 2017. Through 2009 that was mostly the New Residential Sales day, and from 2011 mostly one workday later. Those months take Census's revised-permits day from Wayback captures of its own pages, except two stretches that no capture lists. December 2009 to February 2010 take the 18th workday, which every captured month without a holiday follows. January to March 2000 and every month from December 2017 take the New Residential Sales day from Census's `historic_release_dates.xls`. From December 2017 revised permits come out that day. Past that table, the Release is the 17th workday of the next month. `schedule` prints the page's dates.

`fetch` records the last 3 months released by `--now`, which takes 9 requests plus the schedule page. It catches a missed run and two months released on one day, as on 13 January 2026. A fetched Print is first seen at its Release, unless the fetch came first. The command also uses the fetch time when a Lock passed between the Release and the fetch. `backfill` records every month from the first file, each first seen at its Release.

Census re-posted two files, so their Prints date from the time its directory listing gives. The July 2018 county file was replaced at 16:13 ET on 20 September 2018 to add counties the first file missed, and Census never said which. The September 2006 state file gained the District of Columbia's row at 15:24 ET on 23 May 2018. Backfilled Prints carry no evidence, because their release id, `bps-YYYY-MM`, names the file.

The saved fixtures in `tests/fixtures/game/raw/census_permits/` hold the schedule table, the full county, state and CBSA files for August to October 2026, and the July 2018 county file cut to a few places. These commands run offline on them:

```sh
python3 -m game schedule census_permits --offline --now 2027-07-19T12:00Z
python3 -m game fetch census_permits --offline --now 2026-11-27T18:00Z --ledger /tmp/<lane>-ledger
```

A live `backfill census_permits` makes 919 requests and saves about 66 MB under `data/raw/game/census_permits/`. To rebuild the committed ledger from those saved files without a request, run `python3 -m game backfill census_permits --offline --raw data/raw/game`.

Census's firewall answers "Request Rejected" with status 200 for `State/st0811c.txt`, so the source requests that file as `State/st0811%63.txt`. The run fails on any other page that is not a permits file.

### DOL state claims

Source `dol_claims` has 52 Series, `DOL-AL` to `DOL-WY` plus `DOL-DC` and `DOL-PR`. Each is the state's initial claims as reported on ETA 539, NSA, a whole number, for the week ending on a Saturday. The Print is `c3 + c7` in `ar539.csv`, or the state's row on DOL's weekly page 8. The two can differ even before page 8 posts, because a state revises the CSV in between: California for the week ending 10 October 2020 read 226,179 in the CSV and 176,083 on page 8, and Nebraska for the week ending 24 October 2026 read 465 and 488. DOL's Thursday advance figure (ETA 538) is not read. `DOL-AK`, `DOL-HI` and `DOL-PR` have population 0, because usaciv's `web/data` covers only the contiguous states and DC.

| Command | What it does |
|---|---|
| `python3 -m game backfill dol_claims` | Reads each year's page-8 folder listing, `https://oui.doleta.gov/unemploy/page8/YYYY/`, from 2003, then every page it lists, about 1,230 requests. Today's `ar539.csv` is never read, because it holds revised values. A Print's `first_seen_at` follows the rule below. |
| `python3 -m game fetch dol_claims` | Reads `ar539.csv` for its newest week, then the page-8 listings for that year and the year before, then every page 8 posted in the 8 weeks before the newest week, up to 11 requests. The pages fill the states and weeks the CSV snapshot lacks, so a gap of up to 8 weeks fills itself. A page-8 reading the ledger already holds changes nothing. A Print's `first_seen_at` is the fetch time of the file that carried it. |
| `python3 -m game schedule dol_claims --now <ISO>` | Reads `https://oui.doleta.gov/unemploy/claims_arch.asp` for the releases DOL moves off Thursday, and prints the next 5 Releases at or after `--now`. |

DOL publishes a week on the Thursday after it ends, at 8:30 ET. It publishes on Wednesday instead when that Thursday is a federal holiday by `game.clock.federal_holidays()`, when `claims_arch.asp` lists the Wednesday, or on a day in `KNOWN_MOVES`: Wednesday 23 December 2020 and Wednesday 8 January 2025, which were not federal holidays. `claims_arch.asp` never lists a cancelled release, so `CANCELLED` holds the 7 Thursdays from 2 October to 13 November 2025 that the lapse in appropriations cancelled. The game's Release is due one day later, Friday or Thursday at 8:30 ET, in the same ET week. Its id names the week it reports, such as `dol_claims-2026-11-21`.

A backfilled Print's `first_seen_at` is the release that posted its page 8, the first release after the week's own that is not cancelled. For example, the week ending 3 December 2016 is first seen on 15 December 2016, and the week ending 8 November 2025 on 20 November 2025. That release is the first document that reliably shows the 539 figure. `ar539.csv` sometimes carried a week earlier, such as the week ending 21 September 2024 on the evening of its own release. But Wayback copies from 2016, 2017 and July 2026 lack up to 3 weeks whose due time had passed, and the due-day release shows the advance figure. So every backfilled Print is exactly one release late, which is up to 8 days when a holiday moves its own release to Wednesday, and never early.

A live `fetch` records a week when the CSV first carries it, at the fetch time. A later page-8 reading that differs is an errata candidate.

The archive has gaps, and each gap is a period with no Print. The folder listings lack 38 weeks: those ending 2 March 2019, 30 March to 5 October 2019, 24 December 2022, 30 August 2025, and 20 September to 1 November 2025. The page for the week ending 7 July 2012 is a copy of the next week's page, so `backfill` skips it. A blank page-8 cell, such as Puerto Rico for the week ending 29 July 2006, records no Print.

`tests/fixtures/game/raw/dol_claims/` holds the saved pages that `fetch` and `schedule` read with `--offline`. They are `ar539.csv` cut to the weeks ending 21 March 2020, 14 November 2026 and 21 November 2026, `claims_arch.asp`, the 2025 page-8 listing, the 2026 listing cut to the week ending 14 November, and page 8 for 21 March 2020 and 14 November 2026. The newest CSV week, 21 November 2026, has no row for Nevada, Puerto Rico or Wyoming and no page 8.

The committed `DOL-*.json` files are `backfill`'s output over the pages a live `backfill` saved under `data/raw/game/dol_claims/`. To rebuild them from those pages, without a request, run:

```sh
python3 -m game backfill dol_claims --offline --raw data/raw/game --ledger /tmp/dol-ledger
(cd /tmp/dol-ledger && shasum -a 256 DOL-*.json) | (cd web/data/game/series && shasum -a 256 -c --quiet)
```

### Fixture ledger

`tests/fixtures/game/ledger` holds six made-up Series from source `fixture`. Each monthly Print is first seen on the 20th of the next month at 15:00Z. Each weekly Print is first seen 6 days after its week ends, at 14:00Z.

| Series | Shape | Use it for |
|---|---|---|
| `FX-NSA-M` | NSA monthly, 1 decimal, January 2019 to November 2026. October 2025 is Void with footnote X. | The seasonal term and the October 2025 gap. At `--now 2026-12-07T05:00Z` the target is 2026-11 and the seasonal year is 2024. |
| `FX-SA-M` | SA monthly, 1 decimal. | Naive equal to the latest Print. |
| `FX-NSA-W` | NSA weekly claims, whole numbers, week ending 7 Jan 2023 to 28 Nov 2026. | The year-ago stretch 364 days back. |
| `FX-SA-SHORT` | SA monthly, 36 Prints from November 2023. | `ineligible: 35 of 36 printed periods with a Naive`. |
| `FX-SA-UP` | SA monthly, rises every month. | Spread's low clamped to its median. |
| `FX-SA-FLAT` | SA monthly, 1 decimal, always 3.5. | `scale` at its floor of 0.1. |

`python3 tests/make_game_fixtures.py` rewrites these files and `tests/fixtures/game/scoring_cases.json`. Before a lane records into a ledger, copy the fixture folder and point `--ledger` at the copy:

```sh
cp -R tests/fixtures/game/ledger /tmp/<lane>-ledger
```

### Turns

A Turn is an ET ISO week, such as `2026-W50`, and locks at its Monday 00:00 ET. `game.clock.turn_id(t)` names the Turn whose week holds `t`. That Turn has already locked, so the open Turn is the one after it. At `--now 2026-11-30T05:00Z`, the Lock of 2026-W49, the open Turn is 2026-W50.

| Command | What it does |
|---|---|
| `python3 -m game turn open [--now <ISO>] [--ledger <dir>] [--data <dir>] [--offline] [--raw <dir>]` | Reads every source's `schedule()` into one Release calendar and draws the open Turn's slate from the Releases due in its week. Writes `turns/<turn>/packet.json`, `current.json` and `series.json` under `--data`. Prints the seed, each Release with its share of the 10 Questions, and each Question's Naive and `scale`. A Turn that already has a packet keeps it and prints `<turn>: already open as of <as_of>; the packet is kept`. |
| `python3 -m game turn refresh [--now <ISO>] [--ledger <dir>] [--data <dir>] [--offline] [--raw <dir>]` | Works on the open Turn, the one after the Turn whose week holds `--now`. Rebuilds its packet's history, provisional Naive and Spread from the Prints seen at `--now`, and moves `as_of` to `--now`. `scale` never changes. A Question whose Series the source registry or its ledger header now marks discontinued keeps its last entry and gains `void`. A reason in the registry wins over the header's. With no new Print it prints `no new Print; packet unchanged` and writes nothing. Once the open Turn's Lock passes, `--now` names the next Turn, so the command exits 1 with `<turn> has no packet; run turn open first` until `turn open` runs. |
| `python3 -m game turn baselines [--now <ISO>] [--ledger <dir>] [--data <dir>] [--offline] [--raw <dir>]` | For the Turn whose week holds `--now`, which has locked, writes `turns/<turn>/baselines.json` with Naive, its period L, seasonal year and `years_back`, Spread and `scale` for each Question, rebuilt from the ledger as of `lock_at`. A Question whose Series is discontinued gets `{"id", "void", "scale"}` instead, because #6 makes it Void for every Player and Baseline, and the command prints `<question>: Void, <reason>` for it. When a source's site is down (a 5xx, or a connection or timeout error after the retries) and the Turn's `baselines.json` is already written, it prints `turn baselines <turn>: skipped, a source is down` and the written Baselines, writes nothing and exits 0, because a rerun only picks up a postponement recorded after the Lock and the next run retries. With no `baselines.json` yet, it exits 1. |

`--data` defaults to `web/data/game`. A lane copies it and points `--data` at the copy, so the committed files stay as they are:

```sh
cp -R web/data/game /tmp/<lane>-game
python3 -m game turn open --now 2026-11-30T05:00Z --offline --data /tmp/<lane>-game
```

`--ledger` still defaults to the committed ledger, which `turn` commands only read. To record a Print first, as for a refresh, copy `web/data/game/series` too and pass both folders. Running any `turn` command twice at the same `--now` changes no file. A `turn` command writes compact JSON on one line, so pipe a file through `python3 -m json.tool` to read it. Every instant in a Turn file is UTC with milliseconds, such as `2026-12-07T05:00:00.000Z`, because the Worker compares these as text.

`web/data/game/series.json` holds every registered source's Series, so a PR that adds a source regenerates it and commits the result. `tests/game/test_turns.py` fails with this command when the committed file differs from what `turn open` writes:

```sh
d=$(mktemp -d) && python3 -m game turn open --now 2026-11-30T05:00Z --offline --data "$d" && cat "$d/series.json" > web/data/game/series.json && rm -r "$d"
```

A Question's id is `<series id>/<period>`, such as `EIA-CA/2026-12-07`. It asks the period that its Release first publishes. The packet holds `turn`, `lock_at`, `as_of`, `seed`, `featured`, `releases` and `questions`. Each Release lists its id, time, period, every Series it publishes, number of Questions and its eligible Series. Each Question holds the Series header, the period, its Release's id and time, `scale`, `naive`, `spread` and `history`. The Series header carries `source_name`, how a Release of the source reads to a Player, `label`, what the Series measures, and `non_negative`, whether the Series is floored at 0. A packet without these keys still opens in the browser and still builds with `feeds build`, because a pipeline run that wrote it before the keys existed can reach main after them. Both head each Release by its id and a Question by its unit, the browser also reads `non_negative` as true, and `source_name` warns once per packet, the browser with `console.warn` and `feeds build` on stderr, and the browser warns for `label` and `non_negative` too. `history` lists each period's first Print seen at `--now`, from 3 years before the period on, and at least 36 with a value. An erratum does not replace a first Print there, though Naive and Spread read the corrected value. `naive.years_back` is 1 when the seasonal change comes from last year. Compare it, not `seasonal_year`, because a week ending 30 or 31 December takes its year-ago stretch from its own calendar year.

The draw follows #24 items 7 and 8. A Series is eligible when neither the source registry nor its ledger file's header marks it discontinued, the ledger has not printed the period, and it has Baselines for the period from the Prints seen at `--now`. A Series with population 0 is not on the map and is never drawn. With k Releases in the week, each gets `10 // k` Questions and the earliest ones get one more each until the slate holds 10. A Release with fewer eligible Series than its share passes the rest to the others, earliest first. With more than 5 Releases, the 5 whose ids have the highest `u` from the seed stay. Within a Release the highest keys win, where `key = u ** (1 / population)` and `u = int(sha256(seed + id)[:13], 16) / 16**13`. `web/data/game/series.json` holds each Series' population, so a script can rerun the draw from the packet's seed and its Releases' eligible lists.

An operator file changes a Turn only when it is committed before the command runs:

- `featured/<turn>.json` is `{"featured": [<series id>, ...]}`, at most 2. Each featured Series replaces the drawn Series with the lowest key in its own Release, and the packet's `featured` lists `{"series", "replaces"}`. A third entry, a Series that is not eligible this Turn, or one the draw already picked exits 1 and writes nothing.
- `postponements.json` lists `{"release", "at", "announced_at"}`. A command counts an entry only once `--now` reaches its `announced_at`. When the delay was announced before the Lock of the Turn whose packet holds the Release, its Questions leave that Turn. `turn refresh` marks them `moved_to`, and `turn baselines` skips them. The Turn whose week holds `at` carries them on top of its 10, with `carried_from`, the same `scale`, and Naive at its own Lock. A delay announced after the Lock leaves the Questions in their Turn.
- A postponed Release is the (Series, period) pairs it publishes, not its id, because a source renames a delayed Release after its new date. EIA's schedule names the delayed week `eia-2026-12-16` once its holiday table lists the delay. The Release keeps the id the file gives and sits at the file's `at`. A Release the schedule lists for the same Series and period gives way to it, so the period is never drawn twice. When the schedule shows another date than the file, the file wins. To follow the source's date, change `at`.
- Every `turn` command, including `turn open` on a Turn already open, checks every entry, announced yet or not. The id must be in the schedule as of `--now`, in a written packet's `releases`, or in the schedule as of `announced_at`. Otherwise the command exits 1 and writes nothing. So `turn refresh` and `turn baselines` read the schedule and take `--offline` and `--raw`. Once the source's page shows the delay, an entry for a Release that no packet holds yet fails this check. The schedule already places that Release at its new date, so delete the entry.
- A source can rename a delayed Release before `postponements.json` records the delay. `turn refresh` and `turn baselines` then exit 1 when the schedule lists a Series and period of their Turn's packet under another id, and `turn open` does the same for the Releases it would draw. The message names both ids. Add the old id with its new time and the time the source announced the delay, then run the failed command again. The Questions then leave the Turn before it settles. When the entry lands after the Lock, rerun `turn baselines` for the locked Turn before `turn open`. It skips the moved Questions and marks them `moved_to` in the locked packet, because `turn refresh` no longer runs there. `turn open` will not carry Questions that the earlier packet does not mark `moved_to`, and its message gives the `turn baselines` command to run first.
- An entry may not move Questions that a written `baselines.json` already settles. That happens when the rename shows up only after the Turn's Baselines were written. Every `turn` command then exits 1 and asks for `announced_at` at that Turn's Lock or later. With that time, the Questions stay settled in their Turn and the later Turn does not draw them.

`tests/fixtures/game/turns/` holds operator files for 2026-W50 on the committed EIA ledger. `featured-two/2026-W50.json` swaps in EIA-TX and EIA-WA, which the draw does not pick. `featured-three/2026-W50.json` lists three. `postponements.json` moves `eia-2026-12-08` to Wednesday 16 December, announced on 3 December. Copy one into the `--data` copy before `turn open`.

### The weekly cycle

The weekly cycle runs against the Worker and writes the Lock proofs, the Print snapshots and the scores. Every command is safe to rerun and writes only when its output changed, so a scheduled job commits only when the tree changed. Commands that call the Worker read `WORKER_ORIGIN`, such as `http://127.0.0.1:8787`, and the operator commands read `OPS_TOKEN`, which is `dev-ops-token` in `worker/.dev.vars.example`. A request carries `X-Dev-Now` with `--now`, which a Worker with `DEV_CLOCK=1` takes as its clock and any other Worker ignores.

| Command | What it does |
|---|---|
| `python3 -m game questions sync [--now <ISO>] [--data <dir>]` | Sends the open Turn's Questions to `PUT /api/ops/questions` and prints the ids the Worker changed. A Question the packet marks `moved_to` goes under that Turn's Lock, so run `turn refresh` after a postponement is recorded and before the sync. It sends only the open Turn's Questions, because one changed Question on a passed Lock makes the Worker answer 409 for the whole batch. |
| `python3 -m game lock commit [--now <ISO>] [--data <dir>]` | For each Turn whose Lock has passed and that holds a Question to settle, brings `dump-<lock>.json` and its `.ots` to a matching pair. Both are written through a temporary file and linked into place, so a crash or a full disk never leaves a truncated dump. A Lock with neither gets both from the Worker, written only when the dump's sha256 equals the digest inside the `.ots`. A Lock with one half gets the other from the Worker, checked against the half on disk, which prints `repaired`. A pair already on disk is checked and never fetched, never replaced, and a mismatch there or in what the Worker serves exits 1 with nothing written. An upgraded `.ots` is never replaced by the Worker's pending one. A Lock the Worker has not stamped yet prints `waiting` and exits 0 (ADR 0001). |
| `python3 -m game lock upgrade [--data <dir>]` | For each committed `.ots` with no Bitcoin attestation, asks each calendar its pending timestamp names for `GET <calendar>/timestamp/<commitment>`, over https only. A 404 means Bitcoin has not confirmed it yet. Each pending attestation is handled on its own: an answer that parses, stays inside python-opentimestamps' size limits and holds a Bitcoin attestation with a block height replaces the pending attestation, and the command writes only the `.ots`. A calendar that cannot be reached, answers garbage or is not an https URL prints `failed` with its URI, costs nothing else, and the command exits 1 after it has tried every Lock. Plain http to `127.0.0.1`, `localhost` or `::1` is contacted only when `GAME_ALLOW_LOOPBACK_CALENDARS=1`, which a lane sets when it runs the stub calendar below. |
| `python3 -m game prints poll [--now <ISO>] [--ledger <dir>] [--data <dir>] [--offline] [--raw <dir>]` | For each source with a Question of a passed Lock whose Release time has come and that has no snapshot, runs the source's `fetch_latest()`, records the Prints in the ledger like `fetch`, and snapshots each Print that answers a waiting Question. Then it runs `turn refresh` on the open Turn. A Print that differs from the one the ledger holds is an errata candidate and gets no snapshot. A page fetched at or before the Question's Lock gets no snapshot either, because `settle` would refuse it for good, so the Question stays pending until a later page. Every page that would be snapshotted is checked, a leftover IP included, before the ledger is written, so a refused page exits 1 and leaves the ledger and the Turn untouched. A Question with no Print yet stays pending, and only `voids.json` makes it Void. A live run downloads a BLS flat file only when its Last-Modified shows something new, and records the version it downloaded in `fetch-state.json` under `--data` (below). A `turn refresh` that fails because a source's site is down (a 5xx, or a connection that failed or timed out after the retries) prints `turn refresh <turn>: skipped, a source is down (since <instant>)` and exits 0; `turn-refresh.json` under `--data` keeps that instant until a refresh succeeds, and only 6 hours without one exit 1. DOL's site answers 502 for about 30 minutes from about 07:45Z every night. |
| `python3 -m game settle [--now <ISO>] [--ledger <dir>] [--data <dir>]` | Writes `turns/<turn>/scores.json` for every Turn that locked by `--now` and holds a committed dump and `baselines.json`. A Turn missing either prints `waiting for` the command that writes it. Exits 1, with nothing written for the refused Turn, when a dump does not match its `.ots`, `players.json` is missing, or a Print, Baselines or operator file does not check out. |
| `python3 -m game players export [--data <dir>]` | Writes `players.json`, the list `GET /api/ops/players` answers, which `settle` reads for retirements and deletions. Run it before `settle`: without it a retired Agent keeps collecting skips, so `settle` refuses to run once a Turn has locked and `players.json` is missing. |
| `python3 -m game league build [--data <dir>]` | Writes `league.json`, `records/<player>.json` and `turns/<turn>/changes.json` from every `scores.json`, `players.json` and `sanctions.json`, as the next section describes. Prints `<n> Players, <t> Turns, <g> Governors` and how many files it wrote. Exits 1, writing nothing, when `players.json` is missing or does not check out, a `sanctions.json` entry does not check out, a `sanctions.json` sits under `turns/`, a packet Question has no `series.place.state`, a scores file names a Question no packet holds, or a Question is settled in two Turns. It reads `players.json` and `sanctions.json` first, so a bad one exits 1 even while no Turn has a `scores.json`, where a good one prints `no Turn has a scores.json` and exits 0. |

The order of a week on the local stack:

1. `turn open`, then `questions sync`.
2. Agents and Players `PUT` Forecasts until the Lock.
3. The Worker's scheduled handler stamps the Lock. Locally, run the handler with a time a minute or more past `lock_at`, as the Lock section shows.
4. `lock commit`, then `turn baselines`, then `turn open` for the next Turn.
5. `prints poll` on each Release day. `--offline --raw <dir>` reads saved pages, where the page's `.meta.json` `fetched_at` is the fetch time. Then `players export`, so `settle` knows every retirement, then `settle`, then `league build`. `settle` runs after every poll, and `lock upgrade` runs hourly.

The committed EIA pages end on 23 November 2026, so no Question of 2026-W50 has a Print in them. First copy every source's saved pages into `<dir>` with `mkdir -p <dir> && cp -R tests/fixtures/game/raw/. <dir>/`, because `prints poll` also refreshes the next Turn, and that reads every source's schedule page. Then `python3 -m tests.game.make_raw <dir>` replaces `<dir>/eia` with a copy whose latest week is 7 December 2026, Release Date 8 December, fetched at `2026-12-08T16:00Z`. Four of its weeks hold the values the committed ledger holds, and the added two are the last value plus 1% and 2%. Pass `<dir>` to `prints poll --offline --raw`.

A BLS flat file is big: `sm.data.0.Current` is 335 MB, and the LAUS files `la.data.3.AllStatesS` and `la.data.0.CurrentU25-29` add 51 MB. `download.bls.gov` answers 200 with the whole file to `If-Modified-Since` and `If-None-Match`, and a 304 only to a request whose date equals the file's `Last-Modified` exactly, so a conditional GET does not save the download. A live `prints poll` therefore sends a `HEAD` for each flat file first, and sends the `GET` only when the file's `Last-Modified` is no earlier than the earliest due Release of that source less 24 hours (BLS may stamp a file a little before its Release) and is not the version `fetch-state.json` holds. It prints `waiting: <file> not republished since <Last-Modified>` and exits 0 for what it skipped. A `HEAD` that fails or carries no `Last-Modified` falls back to the `GET`. `fetch-state.json`, directly under `--data`, is an object of flat file name to the `Last-Modified` of the version a run downloaded, such as `{"sm.data.0.Current":"2026-12-18T15:00:00Z"}`. The version noted is the one the `GET` reply carried, never the `HEAD`'s, because the two replies can come from BLS edges that hold different versions: noting the `HEAD`'s would mark a version as read that the run never downloaded, and a Print in it would wait for the next republication. A `GET` with no `Last-Modified` notes nothing. Only `prints poll` writes the file, only for a source that finished, and only when it changed, and the job commits it with the Prints. It is how a run on a Release day, after BLS published the file and its Print has not landed, downloads nothing further until BLS republishes: that run's `HEAD` finds the version it holds. The file only saves downloads, so one that cannot be read as that object (not JSON, another shape, a date that is not an instant, unreadable bytes) is ignored with a warning, `prints poll: ignoring <path>: …`, and the run downloads what is due and writes a good file in its place. `--offline` has no `HEAD`, reads the saved pages as before and writes no `fetch-state.json`. A LAUS file that waits leaves that program's Prints for a later run and does not stop the other program's.

To run 2026-W50 from the repo on the local Worker, start the Worker on port `$port` with `OTS_CALENDARS` set in `worker/.dev.vars` to the two prefixes of the stub calendar below, and start the stub calendar on `$calport` with `--confirm-file "$work/confirm.flag"`, where `$work` is the folder the script below sets. Then run these in order. They copy the committed data, so no tracked file changes:

```sh
work=/tmp/<lane> port=8801 calport=9511
data=$work/game ledger=$work/game/series raw=$work/raw base=http://127.0.0.1:$port jar=$work/cookies.txt
mkdir -p "$work" && cp -R web/data/game "$data"
export WORKER_ORIGIN=$base OPS_TOKEN=dev-ops-token GAME_ALLOW_LOOPBACK_CALENDARS=1

python3 -m game turn open --now 2026-11-30T05:00Z --offline --data "$data" --ledger "$ledger"
python3 -m game questions sync --now 2026-11-30T05:00Z --data "$data"

curl -s -c "$jar" -o /dev/null "$base/auth/dev?github_id=7&created_at=2020-01-01T00:00:00Z"
curl -s -b "$jar" -X POST -H 'Content-Type: application/json' -H "Origin: $base" -d '{"display_name":"Ada"}' "$base/api/players"
token=$(curl -s -b "$jar" -X POST -H 'Content-Type: application/json' -H "Origin: $base" -d '{"name":"Bot","attested":true}' "$base/api/agents" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')
python3 -c 'import json,sys; [print(q["id"], q["naive"]["value"], q["scale"]) for q in json.load(open(sys.argv[1]))["questions"]]' "$data/turns/2026-W50/packet.json" |
while read -r q naive scale; do
	body=$(python3 -c 'import json,sys; n, s = float(sys.argv[1]), float(sys.argv[2]); print(json.dumps({"low": n - s, "median": n, "high": n + s, "model": "naive-band"}))' "$naive" "$scale")
	curl -s -X PUT -H "Authorization: Bearer $token" -H 'X-Dev-Now: 2026-12-02T12:00:00.000Z' -H 'Content-Type: application/json' -d "$body" "$base/api/forecasts/$q"; echo
done

curl -s "$base/cdn-cgi/handler/scheduled?cron=*/5+4-6+*+*+MON&time=$(( $(date -u -j -f %Y-%m-%dT%H:%M:%SZ 2026-12-07T05:05:00Z +%s) * 1000 ))&format=json"
python3 -m game lock commit --now 2026-12-07T05:05Z --data "$data"
python3 -m game turn baselines --now 2026-12-07T05:05Z --offline --data "$data" --ledger "$ledger"
python3 -m game turn open --now 2026-12-07T05:05Z --offline --data "$data" --ledger "$ledger"
python3 -m game questions sync --now 2026-12-07T05:05Z --data "$data"

mkdir -p "$raw" && cp -R tests/fixtures/game/raw/. "$raw"/
python3 -m tests.game.make_raw "$raw"
python3 -m game prints poll --now 2026-12-09T05:00Z --offline --raw "$raw" --data "$data" --ledger "$ledger"
python3 -m game players export --data "$data"
python3 -m game settle --now 2026-12-09T05:00Z --data "$data" --ledger "$ledger"
python3 -m game league build --data "$data"
touch "$work/confirm.flag"
python3 -m game lock upgrade --data "$data"
```

`settle` then prints `2026-W50: 5 settled, 0 Void, 5 pending; 1 Players; scores.json written`, the Agent scores against Naive, and `league build` prints `1 Players, 1 Turns, 0 Governors; league.json written; 1 records and 1 changes files written`. The 5 pending Questions are the DOL claims Questions DOL-AR, DOL-IL, DOL-MO, DOL-NJ and DOL-TX of 2026-12-05, which the fixtures cannot settle: their Release is Friday 11 December, after `--now`, so `prints poll` does not fetch them and `settle` leaves them pending. After `lock upgrade`, `turns/2026-W50/dump-20261207T0500Z.json.ots` holds a Bitcoin attestation. Every command writes under `$work`, and `git status` of the checkout stays clean. `date -u -j -f` is the BSD form. On Linux, use `date -u -d 2026-12-07T05:05:00Z +%s`.

Evidence a Print leaves, under `turns/<turn>/prints/`: `<series>-<period>.json` holds `question`, `release`, `url`, `fetched_at`, `sha256`, `fetched_sha256` and `value`, or `void` with the agency's reason. `<sha256>.gz` is the page, gzipped with a zero timestamp so the same page always gives the same bytes. EIA's CDN puts the requesting machine's IP into its pages as `clientip`, so the command empties that value before it writes the page, whether the page spells it `clientip` or `client_ip`, as a script variable, a JSON member, escaped JSON, or HTML-entity-escaped as `clientip&quot;:&quot;…&quot;`. `sha256` names the committed page, which can differ from `fetched_sha256`, the one the ledger's evidence cites for the page as fetched. A page that still carries an IP after stripping is refused. A snapshot is final. An agency correction goes in `errata.json`.

Two forms of an instant are written. What the Worker or the browser reads, such as `lock_at`, `as_of` and a Release's `at`, is UTC with milliseconds, `2026-12-07T05:00:00.000Z`, because the Worker compares it as text. What Python reads back as the time it recorded is UTC with a fraction only when there is one, `2026-12-08T16:00:00Z` or `2026-12-08T16:00:00.123456Z`, never rounded. That is the ledger, a saved page's `.meta.json` and a snapshot's `fetched_at`. A snapshot once cut `fetched_at` to milliseconds, so a page fetched a fraction of a millisecond after the Lock could read as fetched at the Lock, which `settle` refuses.

`scores.json` holds `turn`, `lock_at`, `questions` and `players`. A Question lists `id`, `series`, `period`, `scale`, `status` (`settled`, `void` or `pending`), `print` when settled, `void` with its reason when Void, `errata` with the notice when `errata.json` re-settled it, and `naive` and `spread`. `naive` is `{"value", "score", "points"}` with `points` 0, and `spread` is `{"low", "median", "high", "score", "points"}`. Both are rebuilt from the ledger as of the Lock and refused when `baselines.json` differs, because a monthly NSA Series' backtest reads about 48 months and the packet's 36 cannot rebuild it. When the two differ because the ledger gained or lost a Print since `turn baselines` ran, the refusal names that Series, period and `first_seen_at`. A Print recorded after the Baselines with a `first_seen_at` before the Lock does it, such as a release time `fetch` kept or a `ledger record --now`. A Player lists `n`, `points`, `forecasts` by Question as `{"low", "median", "high", "score", "points"}`, and `skips`, the Question ids it did not forecast. `score` and `points` come from `game.scoring`, and a Void entry has a null `score` and 0 `points`. `n` counts settled Forecasts and skips and never a Void or pending Question.

The rules `settle` applies:

- A Question settles in the one Turn whose packet last holds it without `moved_to`, which is the Turn whose Lock it closed with. A second delay announced after that Lock, and a rerun `turn baselines` that lists the Question again, never settle it twice. The dump must list exactly that Turn's Questions. It may lack a Void one. Otherwise `settle` exits 1.
- A Player's skips count from the first Turn whose dump holds a Forecast of theirs. They stop from the Turn after the one that holds the Player's `retired_at` or `deleted_at` in `players.json`, which means a Question counts as a skip when the Player was still active at its Lock.
- A Print settles on its snapshot. The ledger must hold the same first Print and cite its evidence. Both fetches must come after the Lock, and `first_seen_at` must be what `fetch` writes for that fetch. A `first_seen_at` before a Lock that passed between the fetch and the release, which `ledger record --now` can write, makes `settle` exit 1.
- `voids.json` is `[{"question", "reason"}]`. `errata.json` is `[{"question", "notice", "value" | "void"}]`, where `notice` is a non-empty citation of the agency's notice, normally its URL. Both sit directly under `--data`, as `<data>/voids.json` and `<data>/errata.json`. One at `turns/<name>` or under `turns/<turn>/` is read by nothing, so `settle` exits 1 and names the path it reads. A missing file reads as empty, and an entry that names a Question no packet holds exits 1. So does one that names a Question postponed to a Turn that has not opened: that Question has no owner until its target Turn opens, so add the entry then. A discontinued Series, `voids.json`, an erratum, the agency's own Void and the Print apply in that order.
- Nothing settles early. An erratum applies only once its Question's first-Print snapshot is committed, so before that the Question stays pending. A `voids.json` entry applies only once the Question's Release time has passed. `--now` is the clock: a snapshot whose `fetched_at` is after it does not exist yet, so a replay with an earlier `--now` settles only what had printed by then.
- Before it scores anything, `settle` checks every committed dump against its `.ots`. A dump with no `.ots`, or whose sha256 differs from the digest inside the `.ots`, exits 1 and names the file, because a dump edited after it was committed is not the dump that was stamped. Once a Turn has locked, `settle` also needs `players.json` and exits 1 naming `players export` when it is missing.
- A Question postponed more than one Turn out has no owner until its target Turn opens. It is skipped, pending, in `prints poll` and `settle`.

`tests/game/stub_calendar.py` serves two stub OpenTimestamps calendars for a lane. From the repo root, run `python3 -m tests.game.stub_calendar --port 9511 --confirm-file <path>` and set `OTS_CALENDARS=http://127.0.0.1:9511/a,http://127.0.0.1:9511/b` in `worker/.dev.vars`. A stamp then stores a pending `.ots`. `lock upgrade` contacts only https calendars, and the stub is plain http on loopback, so export `GAME_ALLOW_LOOPBACK_CALENDARS=1` for `lock upgrade`. It then finds a Bitcoin attestation once the confirm file exists. Without the variable, `lock upgrade` prints `failed` for each stub calendar and exits 1.

### Scenarios

A Scenario is a past week rebuilt as it stood at its Lock and frozen as a packet under `web/data/game/scenarios/` (#17). `index.json` lists the four packets with `id`, `title`, `brief` and `questions`. `warmup-2019.json`, `lockdown-claims-2020.json`, `payroll-crash-2020.json` and `gas-spike-2022.json` each hold the Turn packet fields `turn`, `lock_at`, `as_of` and `questions`, so the sheet reads a Question as it reads a real one. A Question adds `print`, the first Print that settles it with its `first_seen_at` and the archive page that holds it, and `happened`, its one-line note. The history stops at the old Lock, and `print` is never in it.

```sh
python3 -m game scenario build warmup-2019
```

The command rewrites `scenarios/<id>.json` and `scenarios/index.json` under `--data` (default `web/data/game`), reading the ledgers under `--ledger`, and prints the packet's path, Question count, Turn and Lock. A rebuild from the committed ledger changes no byte, and `git diff` stays empty. It makes no request and needs no `--now`. It runs only by hand: no workflow, Worker or `prints poll` step calls it, and a packet changes only by a deliberate commit.

- A Question's Release is the one the live schedule gives its period: BLS's and EIA's own release instant, and for claims `dol_claims.due`, the day after DOL's scheduled release. Its Turn is the ET week holding that instant, as `turn open` assigns it, and its Lock is that Turn's Monday 00:00 ET. The history holds only the points the ledger first saw by that Lock. Naive and Spread come from the ledger as of that Lock, by the rules of `turn baselines`. A Scenario recomputes `scale` as of its Lock (#17 point 7), where a live Turn freezes `scale` when it opens, so the two deliberately differ. All Questions of one Scenario must lock together, or the build exits 1.
- The build checks each Release and each Print against the agency's archive and exits 1 when they differ. A BLS Release must match the date in the archived news release the Print cites, `.../news.release/archives/laus_05172019.htm` for 17 May 2019 at 10:00 ET. An EIA Release must match `eia.release_for`, which reads EIA's archived schedule pages and the federal holiday rule. A claims Release must match `dol_claims.due`. The Print's `first_seen_at` must match the archive too: the Release instant for BLS and EIA, and for claims `dol_claims.first_seen`, the release that posted the week's page 8. The claims Print must also cite that week's `page8/<year>/<mmddyy>.html`.
- A claims Print is first seen after its Release, because the release that posts its page 8 is the one after its own. Kansas for the week ending 21 March 2020 has its Release due Friday 27 March, the day after DOL's Thursday 26 March release, so the Lockdown Scenario's Turn is 2020-W13 and it locks Monday 23 March 2020 at 00:00 ET. DOL's advance figures for that week were public from 26 March, so a later Lock would show them. Its history ends with the week ending 7 March. Its Print, 23,563 from `page8/2020/032120.html`, is first seen Thursday 2 April 2020 at 08:30 ET, a late Print, as the live game would settle it.
- `happened` is a template in `game/scenarios.py`. It may name `{print}`, `{naive}`, `{last}`, `{low}` and `{high}`, which the build fills from the packet, so a figure in a note never differs from the Question's.
- The Scenario index makes the Turn sheet's strip show its Warm-up link `[data-pr=warmup]`, which opens `#scenario=warmup-2019`, and puts a Scenarios button `[data-pr=scenarios-toggle]` in the sheet header.

#### Play a Scenario

A Scenario plays in the Turn sheet, in the same dock, with the same screens and chart. It needs no Worker and no open Turn: a site served from `web/` as it is, with no `current.json`, plays `#scenario=<id>` too. Playing one reads only `scenarios/<id>.json` and never calls `/api/`, `league.json` or `scores.json`. The page's own `/api/session` check for the open Turn happens at boot, before any Scenario.

- **Open.** `#scenario=<id>`, the Warm-up link, or a button in the Scenarios list. An id that is not a packet lands as a first visit does, on the open Turn. The key survives the boot because the extension registers it with `app.hash.register`.
- **Play.** The header reads the Scenario's title, "As it stood at the Lock, Mon 13 May 2019 00:00 ET" and "Scenario: practice, not counted". The Scenario sheet has no countdown, no chip of its own, no sign-in, no Save, no Withdraw and no account menu. The Turn chip in the top bar, `#pr-chip`, is the live Turn's: on a host with an open Turn it stays, and keeps counting down that Turn, while a Scenario is in the dock. The chart stops at the old Lock and draws a week the ledger never printed as empty time, with a dashed bridge `[data-pr=history-gap]`. A Scenario's Drafts are held in memory only, so a reload starts blank. A Low, Median or High beyond 1,000,000,000, in either direction, is refused in the field with `[data-pr=field-error]` ("That is too large to score. …"), as a live field refuses a negative on a Series that can't be negative, so no Scenario scores to infinity.
- **Load.** Picking a Scenario while a sheet is in the dock holds that sheet until the packet arrives: `[data-pr=busy]` reads "Loading the Scenario…" and the sheet's body is `inert`, so nothing typed meanwhile is lost to the swap. The ✕, the Turn chip, a hash with no Turn or no Scenario, or the way back to the Turn cancels the pick, and the Scenario does not open when its packet arrives. A packet that does not load lets the sheet go.
- **Reveal.** Review ends in `[data-pr=reveal]`. It settles every Question in the browser on the packet's Prints and shows all the result cards at once. Review says what Reveal keeps: "Scenario: practice, not counted. Reveal settles it on the first Prints and keeps your best and latest Points on this device. Nothing is sent anywhere." A total that is not a finite number stays on Review with `[data-pr=reveal-error]` and writes no record.

| Handle | Meaning |
|---|---|
| `[data-pr=scenarios-toggle]`, `[data-pr=scenario-panel]` | The header button and the list it opens. The button is hidden until `scenarios/index.json` loads. |
| `[data-pr=scenario-open][data-id]` | One Scenario in the list. It holds `[data-pr=scenario-record]`, "best +197 · latest -851 · practice, not counted", or "not played yet · practice, not counted". Picking one replays it blank. |
| `[data-pr=turn-open]` | "This week's Turn", in the list and on the results, when an open Turn exists. |
| `[data-pr=brief]` | The Scenario's one-line brief, above Question 1. |
| `[data-pr=reveal]`, `[data-pr=replay]` | Reveal on Review, and Replay on the results, which starts blank. |
| `[data-pr=results]`, `[data-pr=result][data-i]` | The results and one card per Question. A card's `data-points` and `data-spread-points` hold the Points to 6 decimals, for a check against `python3 -m game score`. |
| `[data-pr=print]`, `[data-pr=yours]`, `[data-pr=points]`, `[data-pr=spread-points]`, `[data-pr=happened]` | A card's Print (`data-value` is the raw number), your Forecast, your Points, Spread's Points beside them, and the "what happened" note. |
| `[data-pr=total-points]`, `[data-pr=total-spread]`, `[data-pr=total-record]` | The Scenario's total Points for you and for Spread, and the best and latest line. |
| `[data-pr=busy]`, `[data-pr=reveal-error]` | The loading line a held sheet shows, and the reason Reveal refused a total that cannot be scored. Both are hidden until needed. |
| `localStorage["predict:scenario:<id>"]` | `{"v":1,"best":…,"latest":…}`, the total Points of the best and the latest play. The only key a Scenario writes. It never writes `predict:drafts:<turn>` or `predict:coach`, because its help marks live in memory, so a played Scenario leaves the live Turn's strip, Warm-up link and first coach marks as they were. A total that is not a finite number is never written, and the earlier record stays. |

A Scenario's Points are the sum of its Questions' Points, shown to the whole Point. A Question you skip or leave blank counts as Naive and earns 0.

### The League

`league build` is a pure function of every `turns/*/scores.json`, `players.json`, `sanctions.json` and each Question's state, which it reads from `turns/<turn>/packet.json` (`series.place.state`, and a metro that spans states carries its principal city's state). Run twice, it writes nothing the second time. It never reads `web/data/game/scenarios/`, so a Scenario's Points never count (#13 point 9).

| File | Holds |
|---|---|
| `league.json` | `through` (the last Turn), `baselines` (Naive and Spread with `points`, `n`, `standing`), `players` and `governors`. A Player row has `id`, `name`, `kind`, `owner` (an Agent's owner's display name), `operator_run`, `retired`, `points`, `n`, `standing`, `provisional`, `rank`, `title`, `excluded`, `governs` (state codes), `golden_age` (`{"since", "turns"}` or null) and, when sanctioned, `sanctions`. Rows run in rank order, with Excluded rows last. `governors` maps a state code to `{"player", "n", "standing"}`. |
| `records/<player>.json` | `calibration` as `{"k", "n"}`, and `questions`, one entry per Question the Player forecast, skipped or saw Void, by Turn and Question id, with `state`, `result` (`settled`, `skip` or `void`) and `points`. An entry for a Forecast, settled or Void, adds `low`, `median` and `high`, and a settled one also adds `print` and `score`. A skip has none of these. |
| `turns/<turn>/changes.json` | What the Prints so far changed against the Turn before: `titles` as `{"player", "from", "to"}`, `governors` as `{"state", "player", "from"}` (a null `player` is a seat left empty), and `golden_ages` as `started` (`{"player", "since"}`) and `ended` (`{"player", "turns"}`). |

The rules it applies:

- A Player is listed once a dump holds a Forecast of theirs, which is when their `scores.json` row begins. n and Points come from the row, and a row whose `n` differs from its settled Forecasts and skips exits 1.
- A Question counts once. When two Turns' `scores.json` both list the same Question as settled, which `settle` never writes, `league build` exits 1 and names both Turns.
- Standing is Points ÷ max(n, 30), rounded to 9 places, and below 30 the Player is `provisional`. Rank orders by Standing, then larger n, then the earlier first Turn, then id, so it is a total order. Baselines have no rank. Naive's Points are the sum of its per-Question Points, which is 0, and Spread's n counts every settled Question since launch.
- Titles follow #13 point 2 and #24 item 21. Settler while provisional, Chieftain below 0, Warlord from 0 up to Spread's Standing, Prince above it. King, Emperor and Immortal go to the top 25%, 10% and 3% of the non-provisional, non-Excluded Players above Spread's Standing, in rank order, where position × 100 ≤ share × the group's size. Deity is the top non-provisional, non-Excluded Player, whatever their Standing. When Spread's Standing is below 0, Spread counts as 0 for the Warlord and Prince cut and for the King, Emperor and Immortal pool alike, so a Player with a Standing under 0 is never King, Emperor or Immortal. That is a deviation from #13, whose literal reading would make a Chieftain at −0.011 a King when Spread stands at −0.9, and it awaits the operator's amendment.
- A Governor is the best state Standing, Points ÷ max(n, 5) over a state's Questions (skips included in n), among Players with n of 5 or more and a Standing above 0. Ties go to the larger n, then the Turn of the Player's first settled Forecast in that state, then id. A Forecast on a Void Question is not a settled one, so it never sets that Turn. Excluded Players never govern. A seat is recomputed every run.
- A Golden age starts at the third Turn in a row whose Turn Points are positive and ends at the first Turn whose Points are 0 or less, which a Turn the Player skipped entirely is. A Turn counts once every Question of it is settled or Void. The first Turn with a pending Question holds every later Turn back, so a delayed Release pauses a streak and never breaks it.
- `changes.json` of a Turn compares the League after that Turn's settled Questions against the League after the Turn before. A Player who has not forecast yet counts as Settler, so a new provisional Player is no change.

`sanctions.json` sits directly under `--data`, and one at `turns/sanctions.json` or `turns/<turn>/sanctions.json` exits 1 and names the path it reads. It is `[{"player", "action", "reason"}]`, where `player` is the text id of a Player in `players.json`, `action` is `relabel` or `exclude`, and `reason` is public. `relabel` applies to an Agent and changes its `kind` to `human`, with its record intact. `exclude` removes rank, Title and Governor and sets `excluded`, and the Player's Points stay as `scores.json` has them, so no one else's Points change. A Player can hold one entry of each action. A missing file reads as empty.

### Reminder feeds

`python3 -m game feeds build --site <origin> [--now <ISO>] [--data <dir>]` writes `locks.ics`, `turn.ics` and `feed.xml` directly under `--data`. `--site` is required: it is the origin every link is built on, such as `https://game.example.com` or `http://127.0.0.1:9901`. It must be `https://<host name>` with an optional `:<port>` and at most a closing `/`, where the host name is dot-separated DNS labels of letters, digits and hyphens and is not an IP address, or else `http://127.0.0.1:<port>` or `http://localhost:<port>` for a lane, with the port. Anything else exits 1, so no quote, `<`, space, control character, path, query or login ever reaches a calendar's `URL:` or `UID:` line. No host is written into the code, so a lane passes its own Worker's origin. The command prints `locks.ics written, turn.ics written, feed.xml written`, or `unchanged` for a file whose bytes did not change, so a second run at the same `--now` writes nothing.

```sh
python3 -m game feeds build --site http://127.0.0.1:$port --now 2026-12-09T05:00Z --data "$scratch/game"
xmllint --noout "$scratch/game/feed.xml"
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' "http://127.0.0.1:$port/data/game/locks.ics"
venv=<a folder of your own>
python3 -m venv "$venv" && "$venv/bin/pip" install icalendar
"$venv/bin/python" -c 'import sys; from icalendar import Calendar; [print(e["SUMMARY"], e["DTSTART"].dt, e["DTEND"].dt, len(list(e.walk("VALARM")))) for e in Calendar.from_ical(open(sys.argv[1], "rb").read()).walk("VEVENT")]' "$scratch/game/locks.ics"
```

The first build prints `locks.ics written, turn.ics written, feed.xml written` and a rerun at the same `--now` prints `locks.ics unchanged, turn.ics unchanged, feed.xml unchanged`. `xmllint` prints nothing, the `curl` prints `200 text/calendar; charset=utf-8`, and the last line prints one row per event, such as `Last call. Turn 2026-W51 locks 00:00 ET 2026-12-13 23:00:00+00:00 2026-12-14 05:00:00+00:00 1`. The files sit under `data/game/`, so a Worker that serves the scratch site answers them at `/data/game/locks.ics`, `/data/game/turn.ics` and `/data/game/feed.xml`, and the sheet's reminder links point there.

- **The open Turn** is the one after the Turn whose week holds `--now`, as for `turn open`. `locks.ics` holds one event for it and one for each of the next 4 Turns. An event is "Last call. Turn <id> locks 00:00 ET", from Sunday 18:00 ET to the Lock, Monday 00:00 ET, written as UTC instants (`20261206T230000Z` to `20261207T050000Z` for 2026-W50, and `20260308T220000Z` to `20260309T040000Z` in the week the clocks go forward). It is free time (`TRANSP:TRANSPARENT`), links to `<site>/t/<turn>` and carries a `VALARM` with `TRIGGER:PT0S`, at its start.
- **`turn.ics`** holds those events and, once the open Turn's packet exists, one event per Release in it at the Release's own time, 30 minutes long, with the same link and alarm. A Question that `moved_to` a later Turn does not count.
- **`feed.xml`** is Atom, newest first, over the last 8 Turns that have a packet. A Turn that has opened has a "Turn 2026-W50 opened" entry. A Release whose Questions have all landed has a "<name> landed" entry with each Print, Naive's miss, whether Spread's range caught the Print, the median Player Forecast and the best Player. A Turn with no Question pending has a "Turn 2026-W50 settled" entry with the top 3 by Turn Points, the best Agent and the best human, and the Governors in its `changes.json`. An Excluded Player is in none of these lists, and a deleted account reads "anonymous Player", also as the owner in "Bot (Agent of anonymous Player)". A Print appears only once `--now` has reached its Release time and its snapshot's `fetched_at`, so a feed built early never shows a Print early.
- **`xmllint --noout feed.xml`** checks that it is well formed. `icalendar` is not installed on the Mac. Make a throwaway venv with `python3 -m venv <dir> && <dir>/bin/pip install icalendar` to parse the calendars.

### Run a command in tmux

Run each command in its own tmux window, then save the pane:

```sh
tmux -L <lane> new-session -d -s game -c "$PWD"
tmux -L <lane> send-keys -t game 'python3 -m game baselines FX-NSA-M --now 2026-12-07T05:00Z --ledger tests/fixtures/game/ledger; echo "exit $?"' Enter
tmux -L <lane> capture-pane -p -t game > /tmp/swarm-<pr-id>/worker-<n>/<slug>.txt
```

## Play the open Turn on the map

The Turn sheet and the Turn chip read `data/game/current.json` and the open Turn's packet. The weekly cycle commits the open Turn, so the committed `web/data/game` holds the Turn that was open at the last `game-turn` run, and a site served from `web/` shows its sheet and chip. A lane that needs a Turn it opens itself serves a copy of `web/` whose `data/game` is a scratch folder with that Turn opened in it. Nothing in the checkout changes, so a Turn a lane opens by hand can never reach a commit. Only the weekly cycle commits one.

1. Build the scratch site. `$scratch` is a folder of your own. The loop links every file of `web/` except `data`, and every folder of `web/data` except `game`:

	```sh
	scratch=<a folder of your own>
	mkdir -p "$scratch/web/data"
	for f in web/*; do [ "$f" = web/data ] || ln -sfn "$PWD/$f" "$scratch/web/"; done
	for f in web/data/*; do [ "$f" = web/data/game ] || ln -sfn "$PWD/$f" "$scratch/web/data/"; done
	cp -R web/data/game "$scratch/game" && ln -sfn "$scratch/game" "$scratch/web/data/game"
	python3 -m game turn open --now 2026-11-27T21:00Z --offline --data "$scratch/game"
	```

	At that `--now` the open Turn is 2026-W49 and locks at `2026-11-30T05:00:00.000Z`. Another `--now` opens another Turn, as the Turns section shows. Delete `$scratch` when the lane is done.

2. Serve it. For the site alone, `python3 -m http.server <port> --bind 127.0.0.1 --directory "$scratch/web"`, started in tmux like the other servers. With the Worker, add `--assets "$scratch/web"` to the `wrangler dev` command line, after the `--`, so the Turn sheet and the API share one origin.

3. Set the clock in the page, not the server. The sheet counts down and drops Drafts by `Date.now()` in the browser. Install the Playwright clock before the first load, then move it:

	```python
	page.clock.install(time="2026-11-27T21:00:00Z")   # before page.goto
	page.goto("http://127.0.0.1:<port>/")
	page.wait_for_selector("#pr-chip")                 # the Turn has loaded; the chip is not there before
	page.clock.set_system_time("2026-11-30T05:00:00Z") # the Lock; the next load or tick sees it
	page.clock.run_for(3_600_005)                      # fires the chip's hourly tick, so a page left open sees the Lock
	```

	While more than a day remains the chip repaints on the hour, 5 ms past it, so a shorter `run_for` fires nothing and the page keeps the open Turn. `page.clock.fast_forward(3_600_005)` does the same without running the timers in between. Both leave the page on `Turn 2026-W49 · locked` and the locked sheet.

	The Worker keeps its own clock, `X-Dev-Now`, for saves. Without a Worker, `/api/session` answers 404 and the sheet reads as signed out. That adds one console line, "Failed to load resource", per load.

The sheet docks on landing when the hash names no `city`, `state`, `view` or `advisor` key. A hash with `turn=<n>` opens it on Question n, `turn=review` on Review, `turn=rules` on Rules and `turn=week` on Release week. The sheet writes the same key as you move.

In `web/js/ext/predict/`, `sheet.js` is the shell (header, dock, session, the way from one screen to the next) and each screen is its own module that the shell dispatches to by screen kind: `question.js`, `review.js`, `rules.js`, `account-screens.js` (name form, My Agents, Delete account), `week-screen.js`, `notice.js` (refusal and locked) and `scenario.js` (results, Reveal, the Scenario list). The save bar is `save-bar.js` and the account line `account-line.js`. What differs between the live Turn and a Scenario is data, `turn-mode.js` and `scenarioMode` in `scenario.js`, which the screens read. A new mode or a new screen goes there, not as a branch in `sheet.js`.

| Handle | Meaning |
|---|---|
| `#pr-chip` | The Turn chip in the top bar. It appears once the open Turn's packet has loaded, and not at all when there is no Turn or the packet fails. `.lbl` reads `Turn 2026-W49 · locks in 2d 7h · 3 drafts · 0 saved`, where the counts are Questions holding a Draft and Questions holding a saved Forecast. The save bar and Review count them with the same function, so a Draft over a saved Forecast counts in both: a Player with 10 saved who edits one reads `1 draft · 10 saved` on the chip and "**10** saved · **1 draft** not saved yet" on the bar. The forms are `0 saved`, `1 draft · 0 saved`, `8 drafts · 2 saved` and `10 saved`, with Drafts left out at 0. After the Lock it reads `Turn 2026-W49 · locked`. On a bar up to 1760px wide `.pr-short` (`3 drafts · 0 saved`, with no countdown, or `locked`) shows instead of `.lbl`, so `inner_text` reads whichever shows. The button's `aria-label` is always the whole text. `aria-pressed` is true while the sheet is open. `data-state` is `open`, `locked` or `week`. A Player with a Forecast in the Turn that just locked sees state `week`, `.lbl` `Release week · +312 pts` (`.pr-short` `Week · +312 pts`), and a click opens Release week. Everyone else keeps the open Turn's countdown after a Lock. |
| `[data-pr=sheet]` | The sheet's root, in the right dock. Absent when the sheet is closed. |
| `[data-pr=lock]`, `[data-pr=account]` | The Lock line and the account line. Signed out, the account line reads "Not signed in · Sign in with GitHub to save", and the last words are the link `[data-pr=account-signin]`, an `<a>` that returns to Review. With a session and no Player it reads "Signed in with GitHub · Choose your name", and the last words are the button `[data-pr=account-name]`, which opens the name form. While the name form is open it reads "Signed in with GitHub" with no action. A Player ("Signed in as Ada"), a Scenario and a locked Turn ("Not signed in" or "Signed in with GitHub" once the Lock has deleted the Drafts) read as plain text, with no link or button. |
| `[data-pr=dot][data-i]` | Progress dots, 0-based. `data-state` is `draft`, `saved`, `skip` or `none`, `aria-label` says it ("Question 3, Denver: Draft", "Skipped", "Saved" or "Not answered"), and `aria-current` marks the shown one. `[data-pr=dot-review]` opens Review. |
| `[data-pr=question]` | The heading, "<Series> in <place>, <period>?". A metro reads "Boston metro". |
| `[data-pr=note-claims]`, `[data-pr=note-fallback]` | The claims note and the fallback Naive note, when the Question carries them. |
| `[data-pr=chart]` | The SVG. `data-lo` and `data-hi` are the y-domain. `[data-pr=ytick]` are its tick labels. |
| `[data-pr=slot]` | The next-period column. A click in it sets the median, and a drag opens a symmetric range. Drive it with `page.mouse` at a client y that `data-lo`, `data-hi` and the slot's box give. |
| `[data-pr=naive]`, `[data-pr=spread]` | The Naive dot and the Spread band, with `data-value` or `data-low` and `data-high`. |
| `[data-pr=median-handle]`, `[data-pr=low-handle]`, `[data-pr=high-handle]` | The Draft's handles, sliders with `data-value`, `aria-valuemin` and `aria-valuemax`. All three are hidden until the Draft has a median. From then on Low and High sit at the median until the range opens, with class `pr-handle-idle`, and ArrowUp and ArrowDown on one opens that end. |
| `[data-pr=field-low]`, `[data-pr=field-median]`, `[data-pr=field-high]`, `[data-pr=field-error]` | The typed fields. `fill()` sets them, and `aria-invalid` marks a refused value. Low and High are disabled until there is a median. On a Series that can't be negative (gas, claims, jobs, permits, a rate) a negative value is refused, the Draft is unchanged, and `field-error` says "This Series can't be negative." until the next edit or Question, so leaving the field by pressing Next does not move Next. Text that is not a number yet, such as a lone "-", changes nothing. A drag or a key on the chart stops at 0 there. |
| `[data-pr=back]`, `[data-pr=skip]`, `[data-pr=withdraw]`, `[data-pr=next]` | The navigation. Skip moves on. On a Question with a saved Forecast Skip is hidden and `withdraw` takes its place, because a saved Forecast is scored at the Lock whatever the page says. Next on Question 10 reads "Review →". |
| `[data-pr=review]`, `[data-pr=row][data-i]` | Review and its rows. A row's `data-state` is `draft`, `skip`, `saved`, `error` or `none`, and skipped or unanswered rows read "→ Naive". A saved row reads "Saved median 3.720 · v1 · receipt 3fa9…". A Draft whose save failed reads "… · not saved: <reason>". |
| `[data-pr=bar]`, `[data-pr=signin]`, `[data-pr=finish-signup]`, `[data-pr=save]`, `[data-pr=save-error]` | The save bar, at the foot of the sheet on every Question and on Review of an open Turn, and nowhere else: not on the name form, Rules, My Agents, Delete account, Release week, a locked Turn or a Scenario. The body scrolls above it, so it covers no button or field. It holds one message and at most one button, and its `data-state` is `todo`, `error` or `done`. Signed out: "**3 drafts** on this device · not saved yet" and `signin`, "Sign in with GitHub to save", a link to `/auth/github?return=%2F%23turn%3Dreview`. Signed in with no Player: the same message and `finish-signup`, "Choose your name". A Player with Drafts: `save`, "Save 3 Forecasts" (or "Save 1 Forecast"), which reads "Saving…" while the PUTs run, with "**3 drafts** on this device · not saved yet" or, once some are saved, "**2** saved · **8 drafts** not saved yet". A Player with nothing answered: "Nothing saved yet · answer a Question, then save" and no button. All answered and saved: "✓ 10 saved on the site" and no button. `save-error` is the message when a save came back refused: "**2 Forecasts** not saved · your Drafts are kept, and Review says why". Save from the bar stays on the screen it was pressed on. A call that answers `no_session` also puts `signin`, "Sign in with GitHub again", inside its error line, on the sign-up form, My Agents, Delete account and a Withdraw. A save answered 404 `not_found`, which happens when the Turn's Questions are not synced yet, reads "This Question isn't open for saving yet." |
| `[data-pr=account-retry]`, `[data-pr=retry]` | A session or saved Forecasts that could not be read: the Worker is down, did not answer in 20 seconds, or answered 5xx. The account line reads "Could not check your account · Try again" (`account-retry`), and the save bar is in the `error` state with "**2 drafts** kept on this device · Could not reach the server. Check your connection and try again." and `retry`, "Try again". It is not "Not signed in": no sign-in link is offered, the Drafts stay, and nothing can be saved. Either button asks again, and the account line reads "Checking your account…" until it answers. A 404 or a page that is not JSON from `/api/session` is still a host with no Worker, which reads as signed out, and so is a 401 `no_session`. |
| `[data-pr=rules-open]`, `[data-pr=rules]`, `[data-pr=columbus]` | The "?" button, the Rules screen and its Columbus example. |
| `[data-pr=strip]`, `[data-pr=coach]` | The first-visit strip and the shown coach mark, whose `data-mark` is `click`, `baselines` or `skip`. |
| `[data-pr=agent-link]` | "Bring an Agent → agents.md", in the strip and on the Rules screen, a link to `/agents.md`. |
| `[data-pr=saved]`, `[data-pr=edit-saved]`, `[data-pr=withdraw-error]` | On a Question with a saved Forecast, its line "Saved: median … · v1 · receipt 3fa9…" and the Edit button, which turns the saved Forecast into a Draft. Saving that Draft makes version 2. Withdraw sends `DELETE /api/forecasts/<Question>`. Once the Worker answers ok the saved line goes, the Question reads "Withdrawn. …", the dot is `skip` and Review says "Skipped → Naive". A DELETE that fails leaves the saved line and shows `withdraw-error`, "Not withdrawn. <reason>". |
| `[data-pr=signup]`, `[data-pr=signup-name]`, `[data-pr=signup-submit]`, `[data-pr=signup-error]`, `[data-pr=signup-rules]` | The sign-up screen of a first sign-in. The name field holds the GitHub profile name, `fill()` changes it, and the error line shows `name_taken` and the other refusals. Under the field is the plain line "One person, one human Player. Any tools allowed; you decide." followed by `signup-rules`, the underlined link "Read the Rules". The screen has no tick box. The link opens the Rules, and Back there returns to the form with the typed name. |
| `[data-pr=refusal][data-reason]`, `[data-pr=warmup-play]` | The refusal screen. `data-reason` is any `signin_error` the callback sends, which the table of callback failures lists: `account_too_new`, `account_deleted`, `access_denied`, `state_mismatch`, `bad_callback`, `oauth_failed`, `bad_account` or `internal`. It reads "Your GitHub account can join on 16 Feb 2027." for the first, lists the Drafts with "· not saved", and shows `warmup-play`, "Play the Warm-up 2019 Scenario", only once `scenarios/index.json` exists. The sentence "Until then you can play a Scenario, which needs no account." shows only with that button. For any reason after the first three the screen reads "The GitHub sign-in did not finish." |
| `[data-pr=account-open]`, `[data-pr=account-menu]`, `[data-pr=menu-agents]`, `[data-pr=menu-delete]` | The account menu. The button is hidden until the visitor is a Player. Escape, or a click anywhere else on the page, the map and the top bar included, closes the menu. The listener is on the document and goes when the sheet closes. |
| `[data-pr=agents]`, `[data-pr=agent-name]`, `[data-pr=agent-attest]`, `[data-pr=agent-create]`, `[data-pr=agents-error]` | "My Agents" and its form. Creating with the box unticked answers `attestation_required` in `agents-error`. `[data-pr=account-back]` leaves the screen. |
| `[data-pr=token-panel]`, `[data-pr=token]`, `[data-pr=token-copy]`, `[data-pr=token-done]` | The token an Agent was just created or rotated with, shown once. `token-copy` reads "Copied" after it wrote to the clipboard. The token is in no storage, and a reload drops it. |
| `[data-pr=agent][data-id][data-state]`, `[data-pr=agent-forecasts]`, `[data-pr=agent-rotate]`, `[data-pr=agent-retire]`, `[data-pr=agent-retire-yes]`, `[data-pr=agent-retire-no]` | An Agent's row, `active` or `retired`. Retire asks first. A retired Agent has only `agent-forecasts`. |
| `[data-pr=agent-forecast-list]`, `[data-pr=agent-forecast][data-q]` | The Agent's Forecasts for the open Turn, as text rows with no control inside. |
| `[data-pr=delete]`, `[data-pr=delete-confirm]`, `[data-pr=deleted]`, `[data-pr=deleted-back]` | "Delete account" asks first. After the confirm the screen reads "Your account is deleted", and the session is gone. |
| `localStorage["predict:drafts:<turn id>"]` | The Drafts and skips. The key is gone once the Lock has passed. |
| `localStorage["predict:coach"]` | The strip and coach marks already dismissed on this device. |

Arrow keys: with focus anywhere in the sheet but a field, ← and → move between Questions, and the map does not pan. With focus on the page, they pan the map.

### Sign in, register and save from the sheet

The Worker boot above serves the scratch site on the Worker's port, and the Worker needs the Turn's Questions before a save is accepted. A browser lane signs in with the dev login, never GitHub:

1. With the Worker running on `$port` from the scratch site, sync the open Turn's Questions. The page clock does not matter, and the Worker's own clock, which is real time, must be before the Turn's Lock:

	```sh
	WORKER_ORIGIN=http://127.0.0.1:$port OPS_TOKEN=dev-ops-token python3 -m game questions sync --now 2026-11-27T21:00Z --data "$scratch/game"
	```

2. Draft some Questions, open Review, and read where the sign-in link returns to. Then follow the dev login to the same place. `signin_error`, `joins_at` and `signup_name` arrive on that URL's query, as they do from GitHub:

	```python
	href = page.locator("[data-pr=signin]").get_attribute("href")
	ret = parse_qs(urlparse(href).query)["return"][0]          # "/#turn=review"
	page.goto(f"{base}/auth/dev?github_id=9101&created_at=2020-01-01T00:00:00Z&name=Ada+Lovelace&return={quote(ret)}")
	page.wait_for_selector("[data-pr=signup]")                  # a first sign-in
	page.fill("[data-pr=signup-name]", "Ada")
	page.click("[data-pr=signup-submit]")
	page.wait_for_selector("[data-pr=save]")                    # the bar, "Save 3 Forecasts"
	```

	`created_at` ten days ago gives the refusal screen instead. The sheet takes the three query keys off the URL once it has read them.

3. The scratch copy already holds the committed Scenario index, `game/scenarios/index.json`, so the Warm-up button shows. Delete that file and the button goes.

4. Read the API from the page, with `page.evaluate("fetch(...)")`. Playwright's `page.request` does not send the `Secure` session cookie to `http://127.0.0.1`, so it reads signed out.

5. Grant `clipboard-read` and `clipboard-write` to the browser context to read what the token's copy button wrote: `browser.new_context(permissions=["clipboard-read", "clipboard-write"])`.

6. Stub one save with `page.route("**/api/forecasts/EIA-CHICAGO/**", lambda r: r.fulfill(status=422, content_type="application/json", body='{"error":"bad_forecast"}'))`. The other saves go through, and the row of the stubbed one stays a Draft with its reason.

### Release week, the League and the Game lenses

After a Lock the sheet holds two Turns, the open one and the one before it. `data/game/current.json` names them, `open` and `previous`. The week on show is `previous` until the open Turn itself has locked. The page reads that Turn's `packet.json`, its `dump-<lock>.json`, `scores.json` and `changes.json`, and `league.json`, and `records/<player>.json` for My record. It shows a Print only when the page's clock has passed the Question's Release, and that holds for My record too: a row of the record counts only once the clock has passed its Question's Release, whatever the file holds. So move the clock with Playwright (`2026-12-08T12:00:00Z` is after the Lock and before the first Print, `2026-12-09T05:00:00Z` after it). A Turn that has locked and whose files have not appeared costs one request a minute: the packet until it is there, then the dump, then `scores.json`.

To watch a Print land while the page is open, run the cycle's last steps against the scratch site and then move the page clock past the poll. While any Question is still pending the page reads `scores.json`, `league.json` and `changes.json` again every 60 seconds, with the sheet open or closed, because the chip, the map pills and the Game lenses read them too. It stops when every Question has landed or gone Void. The poll fetches in real time, so a lane waits for the answer and then for the page, never for a timer:

```python
page.clock.install(time="2026-12-08T12:00:00Z")      # before page.goto
page.goto(f"{base}/auth/dev?github_id=7101&created_at=2020-01-01T00:00:00Z&return=/%23turn=week")
page.wait_for_selector("[data-pr=week]")
# ... in a shell: prints poll, players export, settle, league build on the scratch data
page.wait_for_function("""async () => (await (await fetch("data/game/turns/2026-W50/scores.json", {cache: "no-store"})).json()).questions.some((q) => q.status === "settled")""")
page.clock.fast_forward("26:00:00")                    # past the Release: the due poll fires and reads the new files
for _ in range(5):                                     # the answers arrive in real time: wait for the page, and if the poll read nothing new, run the next one
    try:
        page.wait_for_selector("[data-pr=card][data-state=landed]", timeout=4000)
        break
    except Exception:
        page.clock.run_for(61_000)
```

`fast_forward` fires the poll that is due once and nothing after it. A `run_for(61_000)` straight after it can run before that poll has answered and rescheduled, so the loop runs the next poll only after the page has had 4 seconds of real time to show the Print. `wrangler dev` reloads after the files change, and for a moment it can answer the page's revalidation of the old `scores.json` with 304. A poll that lands in that moment reads nothing new, and the next one is a minute of page time away, which the loop's `run_for` supplies. The wait before `fast_forward` is real time and needs no clock.

Things that cost a lane time:

- A pill is a canvas overlay, `predict-pills`, in screen space and with no DOM node. Check it by colour: the pill's border is `#e8c66a` and the pop is `#6ee08a`, `#ff8b73` or `#d6d0bd` by the sign of the Points. The pop lasts 4.5 seconds of `performance.now()` and is not drawn under `prefers-reduced-motion: reduce` (`browser.new_context(reduced_motion="reduce")`). Only a Print that lands while the page is open pops, and only for a Player with a Forecast on it.
- Governors need 5 settled Questions in one state for one Player. The cycle's one Turn gives none, so a lane writes earlier Turns of its own under the scratch `turns/` (a `packet.json` and a `scores.json` each, over real Players from `players.json`) and runs the real `python3 -m game league build`. Say so in the PR body.
- On macOS, `cp -R` stops with "could not copy extended attributes ... Attribute not found" and exits 1: every time for the Worker's D1 folder, `worker/.wrangler`, and on some runs for `web/data/game`, where it names a different file each time but still copies all of them. Use `cp -RX`, which skips extended attributes, for both. A lane once found a ledger file full of NUL bytes after `shutil.copytree`. A rerun over the 7,683 files of `web/data/game` copied every byte, so compare a scratch copy with its source before a cycle reads it.
- Deleting a file or a subfolder under the folder a `wrangler dev --assets` serves only prints "Reloading local server...", and the Worker stays up. Deleting a folder that the assets tree links to, such as the target of the `web/data/game` symlink, ends the Worker with "ENOENT: no such file or directory, stat '.../web/data/game'". Overwrite files in place, or stop the Worker before you put a saved game folder back, and start it again without wiping `worker/.wrangler`, or the Players are gone.
- A Worker that did not run the weekly `questions sync` for the open Turn answers a save with 404 `not_found`. A second Worker for trunk needs its own sync.

| Handle | Meaning |
|---|---|
| `[data-pr=views]`, `[data-pr=view-turn]`, `[data-pr=view-week]` | The switch under the sheet's title, "Turn 2026-W51" and "Last Turn · Release week", with `aria-pressed`. Hidden while there is no week, and after the open Turn itself has locked. |
| `[data-pr=player-title]` | "Title · Warlord", under the account line, for a signed-in Player the League lists. |
| `[data-pr=week][data-spectator]`, `[data-pr=week-loading]` | Release week. `data-spectator` is `true` for a visitor with no Forecast in that Turn, who then sees `[data-pr=week-spectator]` and the Baselines, and never a "your range" row. Until `/api/session` has answered, the screen is `[data-pr=week-loading]`, "Loading your Release week…", so a signed-in Player never reads the spectator text first. `#turn=week` opens it, and the sheet writes the same hash. |
| `[data-pr=week-summary][data-mode]`, `[data-pr=week-points]`, `[data-pr=week-counts]`, `[data-pr=golden-line]`, `[data-pr=changes]` | The summary. `data-mode` is `mine` or `spectator`. `week-points` reads "+367 pts" and carries `data-sign`. `week-counts` reads "5 of 10 settled · ranges caught 2 of 5 (aim 80%)". `changes` lists the Turn's `changes.json` as lines, the viewer's own first. |
| `[data-pr=release][data-id][data-state]`, `[data-pr=release-state]` | One section per Release, `landed` or `pending`, with "pending · 2 of 5 in" while some of its Questions are in. |
| `[data-pr=card][data-id][data-state]`, `[data-pr=card-fly]`, `[data-pr=week-result][data-sign]` | One card per Question, `landed`, `pending` or `void`. `aria-current` marks the card whose place the map shows. A click on the card, or on `card-fly`, flies the map to its place. `week-result` is the result line and leads with Points: "+130 pts · Print $3.816; your range 3.720–3.903 caught it; Score $0.014 vs Naive $0.133". A landed Question with a Forecast of yours and no row in `scores.json` reads "No score for your Forecast · Print …", with no Points and `data-sign="none"`. |
| `[data-pr=spark]`, `[data-pr=spark-print]`, `[data-pr=spark-range]` | The card's sparkline. `spark-print` exists only once the Print has landed, and `spark-range` only for a viewer who forecast. |
| `[data-pr=everyone-toggle]`, `[data-pr=everyone]`, `[data-pr=everyone-row][data-kind]`, `[data-pr=everyone-more]`, `[data-pr=rationale]` | "Everyone's Forecasts (5)". Nothing is drawn until it opens. The rows are the two Baselines, then Players by Points, with an Agent's model and its `rationale` from the dump, and the `[data-pr=excluded]` mark on an Excluded Player. `everyone-more` shows the next 25. A repaint, from a toggle, a filter, a Show more or the minute's poll, leaves keyboard focus on the same control. |
| `[data-pr=league]`, `[data-pr=league-filter][data-filter]`, `[data-pr=league-note]`, `[data-pr=league-more]`, `[data-pr=league-empty]` | The League block. The filters are `all`, `human` and `agent`, with `aria-pressed`, and the note reads "Humans are people (with any tools)." Naive and Spread show only under All. `league-more` shows the next 25 rows. |
| `[data-pr=league-row][data-id][data-kind]`, `[data-pr=baseline][data-id]` | A Player's row, or a Baseline's. A row holds `[data-pr=kind]`, `[data-pr=owner]` ("owner Ada", Agents only), `[data-pr=provisional]` ("provisional · 5/30"), `[data-pr=title-chip]`, `[data-pr=governor]` ("Governor · OH WA"), `[data-pr=golden]` ("Golden age · 6") and `[data-pr=excluded]`. |
| `[data-pr=play-next]` | "Play Turn 2026-W51 · locks Mon 00:00 ET", fixed at the foot of every post-Lock view. It has `aria-disabled="true"` while the sheet's Turn is locked and no next Turn is open, and a click then does nothing. |
| `.lp-tile[data-id=game_record]`, `.lp-tile[data-id=game_governors]` | My record and Governors in the lens picker, under the "Game" group. A lens is registered only when there is something to show: Governors once `league.json` is read, My record once a signed-in Player has a record. |
| `[data-pr=governor-filter]`, `[data-pr=governor-kind][data-kind]` | The All, Humans and Agents buttons under the Governors legend. A kind hides the Governors of the other kind: their states have no colour, and no other Player takes them. Hovering a state names its own Governor, even one the legend files under "Other Governors". |

### Share, path links and reminders

A result shares as a link and as a 1600 by 900 PNG card (#21). The link is a path on the page's own origin, so nothing in the code names a host, and it opens the view in the Worker's page (`/t/...` and `/r/...`, above). Reading a card's text and saving its file go through the page:

```python
page.add_init_script("""(() => { window.__drawn = []; const f = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (t, ...a) { window.__drawn.push(String(t)); return f.call(this, t, ...a); }; })()""")
page.reload()
page.wait_for_selector("[data-pr=share-turn]")
page.click("[data-pr=share-turn]")
with page.expect_download() as d:
    page.click("[data-pr=share-download]")
d.value.save_as("turn-card.png")
card = [t for t in page.evaluate("window.__drawn") if "pts" in t or "settled" in t]   # ["+367 pts · ", "5 of 10 settled"]
```

The init script runs before the page's own, on the next navigation and not on the page that is already open, which is why the snippet reloads; `page` is the Release week of a signed-in Player, `#turn=week`. After it every string a card draws is in `window.__drawn`: Playwright cannot read text out of a PNG. The map draws its labels on a canvas too, so the list holds those as well, and the filter picks the card's. The saved file is named `turn-<turn>.png`, `question-<question id with each / as ->.png` or `scenario-<id>.png`, and `d.value.suggested_filename` has it. Grant `clipboard-read` and `clipboard-write` to read what Copy link wrote with `page.evaluate("navigator.clipboard.readText()")`.

- **A card** is "Ada +367 pts · 5 of 10 settled" with one bar per Question and "due" for a Print not in yet, "void" for a Void Question. A Question card has the Question's history, the Naive mark, Spread's band, the Player's range and the Print, with the Points. An Agent's card reads "Agent of Ada", an Excluded Player's carries the "Excluded" mark and no Title, and a deleted account reads "anonymous Player". A Scenario's card is stamped "Scenario · practice" and reads "not counted in any League". A card is drawn when Download image or Share… is pressed, never before, and the popover's `data-draw-ms` holds the milliseconds to draw and encode it.
- **A link before the Lock** carries no value and no sign of whether the sharer forecast. `/r/...` before the Lock is a 404, so no Player's link names a result that has not landed.
- **Where a link lands.** `/t/<open turn>` opens the sheet on the first screen and `/t/<open turn>/<question>` on that Question, with the first-visit strip. `/t/<locked turn>` opens that Turn's Release week, and `/t/<locked turn>/<question>` the same week with that Question's card open (`aria-current`, Everyone's Forecasts shown) and its place on the map, for a signed-in Player and a signed-out visitor alike, however late `/api/session` answers: the request waits for the first draw of the week, is used once, and is dropped when the visitor leaves the week. `/r/<player>/<locked turn>[/<question>]` is that Player's Release week. A deep link overrides the landing rule that opens the sheet on the Turn. If the Release week's files fail to load (a 500, a network error), the link reads as a Turn with no files: the sheet opens on the Turn as for a first visit, the session is still read, and the address goes back to `/`. Leaving the view puts the address bar back at `/`.

| Handle | Meaning |
|---|---|
| `[data-pr=share-turn]` | "Share this Turn", in the Release-week summary. It opens the popover for the Turn card of the Player the week is for, with the link `/r/<player>/<turn>`, or `/t/<turn>` for a visitor with no result. |
| `[data-pr=share-question]` | "Share" on a landed Question's card. Its popover has the Question card and `/r/<player>/<turn>/<question>`. A pending or void Question has no button. |
| `[data-pr=share-player][data-id]` | "Share" on a League row (not on a Baseline's), for that Player's Turn card and link. |
| `[data-pr=share-scenario]` | "Share" on a Scenario's results. The link is `<origin>/#scenario=<id>`, which opens the Scenario, never an `/r/` path. |
| `[data-pr=share-pop]`, `[data-pr=share-what]` | The popover, a `role=dialog` fixed under its button, above it when the viewport has no room below, and held inside the viewport's left and right edges. `data-draw-ms` appears once a card has been drawn. `share-what` names the card as text: "Turn card · 2026-W50". Escape closes it from wherever focus is. So do a press outside it and focus moving to another control; a Tab to the browser's own bar leaves it open until focus is back in the page. |
| `[data-pr=share-copy]`, `[data-pr=share-download]`, `[data-pr=share-native]` | Copy link, Download image ("1600×900 PNG"), and "Share…", which exists only where `navigator.canShare({files})` takes a PNG. Headless Chromium has none. |
| `[data-pr=share-status]`, `[data-pr=share-url]` | The status line ("Link copied to the clipboard", "Drawing the card…", "Saved turn-2026-W50.png") and the read-only link box that opens when the clipboard refuses. |
| `[data-pr=week-who]` | "Ada's results · Settler. Their Forecasts are public since the Lock.", at the top of a Release week built for another Player, and absent from the visitor's own. |
| `[data-pr=remind]`, `[data-pr=remind-dismiss]` | "Remind me before Lock?" under the rows of Review, once per device. The first save that lands for a Player with no saved Forecast earns it, on whatever screen the Save was pressed (a Question's bar or Review), and `localStorage["predict:remind"]` reads `{"v":1,"pending":true}`. The earned offer survives later saves and a reload, and shows the next time Review renders: only then does the key read `{"v":1,"offered":true}`. It goes when Review is left, and "No thanks" closes it. Once shown, a later save, a reload and a new session do not show it again. A Player who already had a saved Forecast earns nothing. |
| `[data-pr=remind-line]`, `[data-pr=remind-rules]` | The same links as a line in the visitor's own Release-week summary and in Rules. |
| `[data-pr=remind-links]`, `[data-pr=remind-webcal]`, `[data-pr=remind-google]`, `[data-pr=remind-atom]` | "Add to your calendar" (`webcal://<host>/data/game/locks.ics`), "Google Calendar" (`https://calendar.google.com/calendar/r?cid=<that webcal link>`, opens a new tab) and "Atom feed" (`<origin>/data/game/feed.xml`). The host is the page's own. |

`node --test web/js/ext/predict/` runs the unit tests. On Node 22 and later `package.json` points the directory at `run-tests.js`, which imports every `*.test.js`, because those versions would otherwise load `index.js` as the test file and pass with no test run. A new test file needs nothing added. `node --test web/js/app/*.test.js` runs the loader's tests (`web/js/app/loader.js`, the one way the page reads a JSON file: ok, missing or failed).

## Read a CI run

`.github/workflows/ci.yml` has one job, `ci`. It runs on `john-usgame-1`, a docker container on john-linux with the labels `self-hosted, Linux, X64, usgame`, 4 CPUs and 4 GB. The runner takes one job at a time, and no GitHub-hosted runner is used. The container's `nproc` reports the host's 8 CPUs, but its quota is 4.

The draft and ready rule:

- A draft PR runs nothing. Its `ci` job reads skipped. `gh pr ready <number>` starts the run, and the run at the PR's head SHA is the proof that the checks pass. `python3 scripts/land.py <pr>` waits for that run before it merges (Land a PR).
- A PR whose head repo is not `ailabhq/us-game` is skipped the same way, so a fork never runs code on the runner.
- A push to a ready PR cancels that PR's run in progress. A run for `main` is never cancelled.
- Every ready PR and every push to `main` starts the job, so `ci` always reports and can be a required check. Its `Scope` step runs `git diff --name-only -z` (the PR's merge commit against its first parent, or a push against `github.event.before`) through `python3 scripts/ci_scope.py`, which prints `skip` when every path is under `docs/` or is Markdown outside `web/`, and `run` otherwise, for a path under `web/`, for an empty diff and for a diff that could not be read. On `skip` every later step is skipped and the job still ends green, in seconds. A draft or fork PR's job reads skipped, which branch protection counts as passing. GitHub does not merge a draft, and a fork PR is kept off the runner, not blocked.

The job's steps after `Scope` run `python3 -m unittest discover -s tests`, `python3 -m pipeline check`, `node --test web/js/ext/predict/`, `node --test web/js/app/*.test.js` and `npm ci --prefix worker && npm test --prefix worker`, and are named `Unit tests`, `Pipeline check`, `Predict extension tests`, `Loader tests` and `Worker tests`. The last three read skipped when their folder does not exist. `Unit tests` runs each test file as its own `python3 -m unittest discover -s tests -p <file>`, four at a time. It prints one `ok <file> Ran <n> tests` line per file, or `FAIL <file>` followed by that file's output.
`tests/game/test_settle_committed.py` is one of those files. It copies `web/data/game` without `series`, reads the committed ledger in place, and runs `python3 -m game settle` at a time one day after the latest committed Lock. It fails with settle's message when a code change makes a committed `baselines.json` differ from the Baselines rebuilt at the Lock, which would otherwise refuse every later `game-prints` run.
The first step after `Scope`, `Guards`, runs `python3 scripts/guards.py` (also `npm run guards`) in a few seconds. It holds six ratchets against `scripts/guards.baseline.json`, the debt present when it landed: `copies` (jscpd over `web/js`, `worker/src` and `game`, test files and the test kit included, a block of 4 lines and 50 tokens or more), `owned-rules` (a rule that has one home, written out again: `verdict` in `web/js/ext/predict/results.js` for whether a range caught the Print, `signedPct` in `web/js/format.js` for a signed percent, `swapGlobals` in `web/js/ext/predict/testkit.js` for a test that sets a browser global; jscpd cannot see a one-line rule, so each has its own pattern in `OWNED` in `scripts/guards.py`, and a shared helper found written twice gets a new entry), `swallowed-errors` (`.catch(() => null)` and an empty `catch {}`), `file-size` (a line budget per file: `web/js/main.js`, `web/js/app/boot.js`, `web/js/ext/predict/sheet.js` and `game/__main__.py`, which is argparse and dispatch only, have their own, every other file has the default ceiling), `dead-code` (knip for `web/js` and `worker/src`, vulture for `game`) and `cron-weekdays` (a cron in `worker/wrangler.toml` or `.github/workflows` whose day-of-week field holds a digit, because Cloudflare counts 1 as Sunday and GitHub counts 1 as Monday; spell it `MON`..`SUN`). More findings than the baseline allows fails the step, and each line names the rule, the `file:line` and the fix. Fewer findings only prints a `WARN` naming the baseline entry to lower or delete, so a PR that removes baselined debt never breaks another open PR. `python3 scripts/guards.py --prune` applies those warnings. The baseline only shrinks: never raise a number or add an entry to get a PR through. knip runs in production mode, so an export that only a test imports is dead. Its entries are `web/js/main.js`, every `web/js/ext/*/index.js` (loaded by `import(spec)`, which knip cannot follow) and the two `web/dev` pages. A file knip cannot reach from them fails the rule, because its exports would go unchecked: a new computed `import()` needs its entry added to `KNIP_WEB` in `scripts/guards.py`.

Four more rules have no baseline, because a finding is fixed and never allowed: `doc-links` (every `<path>.md`, `<path>.md#anchor` and `<path>.md, "Heading"` in code and docs must name a file and a heading that exist, with the heading's GitHub slug for an anchor), `fork-ledger` (a file of the usaciv import, listed with its sha256 in `scripts/usaciv-files.json`, that differs from it needs a row in `FORK.md`), `keep-in-sync` (a comment in `web/js`, `worker/src` or `game` that says two files must be kept equal) and `two-clocks` (a function in `web/js` that compares a clock read, `performance.now()`, `Date.now()` or the exact name or `this.` path the module assigns one to, so `const now = performance.now()` makes `now` a clock but not `settings.now`, and also waits on `setTimeout` or `setInterval`). A mocked timer leaves the clock real, so such a decision passes or fails with the speed of the machine. Decide with the timer instead: a pending timer means the window is still open, as `createCameraEvents` in `web/js/app/hit.js` and `pendingTap` in `web/js/app/input.js` do. A clock the decision truly needs is passed in beside the timers, as `createChip` in `web/js/ext/predict/chip.js` takes `now` and `timers`. When a framework calls an export by name, the fix is not the baseline: make that file an entry in `KNIP_WEB` or `KNIP_WORKER` in `scripts/guards.py`, with a comment saying who calls it.

```sh
gh run list --branch <branch>
gh run view <run-id> --log
gh run view <run-id> --json jobs --jq '.jobs[0] | [.startedAt, .completedAt], (.steps[] | [.name, .conclusion] | @tsv)'
gh api repos/ailabhq/us-game/actions/runners --jq '.runners[] | [.name, .status, (.labels | map(.name) | join(","))] | @tsv'
```

`Runner name: 'john-usgame-1'` and the `GITHUB_TOKEN Permissions` block, `Contents: read` first, are in the `Set up job` part of the log. `gh run rerun <run-id>` reruns a run for its timing. The job's budget is a median of 5 minutes.

## Land a PR

Merge with `python3 scripts/land.py <pr>`, never with `gh pr merge` or `gh pr checks --watch`. DOORS.md sets the level to `merge`, so an agent lands its own PR once `ci` is green, and `land.py` is what checks that. `gh pr checks --watch` can return while `ci` is still pending, and on 3 December 2026 an agent merged #98 that way. Branch protection cannot require `ci` instead: the game workflows push data commits straight to `main` with `GITHUB_TOKEN`, those commits get no `ci` run (see Weekly schedule), and a protected `main` blocked production until the rule was reverted.

```sh
python3 scripts/land.py <pr>              # waits, then merges
python3 scripts/land.py <pr> --dry-run    # every check, no merge
python3 scripts/land.py <pr> --human      # a human approved a PR that changes a one-way path
```

`land.py` does these steps, in this order:

1. It reads the PR's head SHA and refuses a PR that is closed, merged or a draft.
2. It reads the one-way paths from the `## One-way paths` list of DOORS.md on the PR's base branch, and refuses a PR whose files, or whose renamed-from paths, match one, unless `--human` is given. `--human` skips only this step and never the check on `ci`.
3. It polls `GET /repos/ailabhq/us-game/commits/<sha>/check-runs` until the `ci` check run of `github-actions` for exactly that SHA is `completed`. A `ci` run for an older SHA never counts. If the PR's head changes during the wait, it stops.
4. It refuses unless the conclusion is `success`. `skipped`, `cancelled` and `failure` all refuse.
5. It reads the head once more, then merges with a merge commit and sends the SHA, so GitHub refuses the merge if the head moved. This is the REST form of `gh pr merge --merge --match-head-commit <sha>`.

Each refusal prints one line on stderr that names the next step, and sets an exit code:

| Exit | Meaning | Next step |
|---|---|---|
| 0 | Merged, or `--dry-run` found nothing in the way. | None. |
| 1 | `ci` completed without `success`. | Read the run at the URL in the line, fix it and push. |
| 2 | The PR changes a one-way path. | Ask a human to land it, or pass `--human` after a human approved. |
| 3 | The head moved while waiting or merging. | Run `land.py` again for the new head. |
| 4 | No completed `ci` run for the head within `--timeout`, 1800 seconds by default. | Check that the runner `john-usgame-1` is online, as in Read a CI run. A draft PR needs `gh pr ready <number>`. |
| 5 | The PR is closed, merged, a draft, or in conflict. | Fix the PR. |
| 6 | The GitHub API or DOORS.md could not be read. | Check `gh auth status` and the network. |

The token is `GH_TOKEN` or `GITHUB_TOKEN`, else `gh auth token`. `--dry-run` also reads a merged PR and reports the `ci` run it found, so `python3 scripts/land.py 99 --dry-run` is a safe check that the script reads the runs. `tests/test_land.py` runs the script against a fake GitHub API.

Two agent hooks deny a shell command that runs `gh pr merge`, or `gh api` on a `pulls/<n>/merge` path, and point at `land.py`. `scripts/block_gh_pr_merge.py` holds the rule and reads a PreToolUse payload on stdin. `.claude/settings.json` runs it before each Bash call of Claude Code, and `.omp/hooks/pre/land-gate.ts` runs it before each bash call of omp. The hook stops a mistake, not a determined caller: `land.py` is the gate that checks `ci`. A command that only quotes `gh pr merge`, such as a commit message, is allowed.

## Deploy

The site and the Worker deploy together as one Cloudflare Worker, `us-game`, on `https://game.ailab.to`. The account is on the Workers Free plan, so nothing in `worker/wrangler.toml` may need Paid. The Free limits that bind are 10 ms of CPU per request and per Cron Trigger, 100,000 requests a day, 50 subrequests per request, 5 Cron Triggers per account and 20,000 static asset files per version. The site ships 7,856 files today, and `wrangler deploy` prints the count as "Read N files from the assets directory". The weekly cycle adds files under `web/data/game/`, so watch that number.

### What triggers a deploy

`.github/workflows/deploy.yml` has one job, `deploy`, on `john-usgame-1` with the labels `self-hosted, usgame`. The job runs only when `github.repository` is `ailabhq/us-game` and the ref is `refs/heads/main`.

- A push to `main` that changes a file under `worker/` or `web/` starts it. A push that changes only `game/`, `docs/`, `tests/`, `pipeline/` or `.github/` does not.
- `gh workflow run deploy.yml -R ailabhq/us-game --ref main` starts it by hand. The job skips any other ref.
- No pull request starts it. The workflow has no `pull_request` trigger.
- A data commit from the weekly schedule starts it by `workflow_dispatch`, because a push made with `GITHUB_TOKEN` starts no workflow. See Weekly schedule.
- Runs share the concurrency group `deploy` and never cancel a running deploy. A run waits behind the one in progress. GitHub keeps one waiting run, so a newer push replaces an older waiting run, and the newest deploy carries every change before it.

The steps run in this order, and a failed step skips the rest:

1. `Install wrangler` runs `npm ci --prefix worker --prefer-offline --no-audit --no-fund`.
2. `Apply D1 migrations` runs `npx wrangler d1 migrations apply us-game --remote` in `worker/`.
3. `Deploy` runs `npx wrangler deploy` in `worker/`.

Only steps 2 and 3 get `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Step 3 also deploys the custom domain `game.ailab.to`, which creates its own DNS record, and the Cron Triggers `*/5 4-6 * * MON` and `*/5 * * * *` from `wrangler.toml`. `workers_dev = false` leaves the custom domain as the one origin, so the GitHub OAuth callback is `https://game.ailab.to/auth/github/callback` and no other. The first Cron Trigger runs the Lock stamp and nothing else. The second starts the game workflows (Weekly schedule). Mondays 04:00 to 06:55 UTC cover Monday 00:00 ET in both EST and EDT. On a D1 with no Question, a run finds no Lock, sends no request and writes nothing.

To check a change to the config before it merges, run both from `worker/`. Neither needs a login:

```sh
npx wrangler deploy --dry-run --outdir <scratch>
npx wrangler triggers deploy --dry-run
```

The first builds the bundle into `<scratch>/index.js` and lists the bindings `env.DB (us-game)` and `env.ASSETS`. The second lists `game.ailab.to (custom domain)` and `schedule: */5 4-6 * * MON` and `schedule: */5 * * * *`. Neither prints the D1 database id.

### Secrets and variables

GitHub repo secrets, used only by the two wrangler steps: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The weekly schedule reads more secrets and two repo variables, which the Weekly schedule section lists. The D1 database id is in `wrangler.toml`, because an id is not a secret.

Worker secrets, set in the Cloudflare dashboard and never in the repo: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_ID_SALT` and `OPS_TOKEN`, and a fifth, `GITHUB_DISPATCH_TOKEN`, that only the game cron reads (Weekly schedule). `wrangler.toml` has no `[vars]`, so a deploy leaves them as they are. With one unset, the Worker fails closed, and the map still loads. These are the answers observed on a local Worker with a fresh D1 and none of `DEV_AUTH`, `DEV_CLOCK` or the four secrets:

| Unset | What the Worker does |
|---|---|
| `GITHUB_CLIENT_ID` | `GET /auth/github` redirects to GitHub with `client_id=undefined`, and GitHub refuses it. No session starts. |
| `GITHUB_CLIENT_SECRET` | The callback sends the token exchange without a secret. GitHub refuses it, and the callback redirects with `signin_error=oauth_failed`. |
| `GITHUB_ID_SALT` | Every sign-in, sign-up and account deletion reaches the salted hash and fails. The callback redirects with `signin_error=internal`, and the other routes answer 500 `internal`. No session and no Player row is written. |
| `OPS_TOKEN` | Every `/api/ops/` request answers 401 `bad_token`, whatever token it sends. |

With all four unset, `/`, `/data/sources.json` and `/js/main.js` answer 200, `/api/session` answers `{"player":null}`, and `/auth/dev` answers 404. So the first deploy is safe to run before the secrets exist.

`DEV_AUTH` and `DEV_CLOCK` are never set in production. They live only in `worker/.dev.vars`, which git ignores and `wrangler deploy` never uploads. A dry run with a filled `worker/.dev.vars` lists the same two bindings and a bundle that holds none of its values. `OTS_CALENDARS` stays unset too, so the stamp uses the four default calendars.

### The operator's one-time steps

Do these in order.

1. Create the Cloudflare API token. In the dashboard, go to My Profile → API Tokens → Create Token and pick the template "Edit Cloudflare Workers". Add the permission Account → D1 → Edit. Scope Account Resources to this account only and Zone Resources to the zone `ailab.to` only. If the first deploy fails on the custom domain with an authentication error, add Zone → DNS → Edit for `ailab.to`.
2. Store the token and the account id as repo secrets. The account id is on the Workers & Pages page of the dashboard:

	```sh
	gh secret set CLOUDFLARE_API_TOKEN -R ailabhq/us-game
	gh secret set CLOUDFLARE_ACCOUNT_ID -R ailabhq/us-game
	```

3. Create the GitHub OAuth app in the ailabhq org. Go to the org's Settings → Developer settings → OAuth Apps → New OAuth App. Set the homepage to `https://game.ailab.to` and the authorization callback URL to `https://game.ailab.to/auth/github/callback`. Generate a client secret. The Worker asks for no scope.
4. Merge the PR. The push starts the first deploy, and the Worker `us-game` exists once it is green. `gh run watch -R ailabhq/us-game` follows it. From here `https://game.ailab.to/` serves the map, and sign-in stays closed until the next step.
5. Add the four Worker secrets. In the dashboard, go to Workers & Pages → us-game → Settings → Variables and Secrets → Add, and pick the type Secret for each. `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` come from the OAuth app. `GITHUB_ID_SALT` and `OPS_TOKEN` are random strings, such as the output of `openssl rand -hex 32`. Keep a copy of `OPS_TOKEN`, because the dashboard never shows a secret's value again.
6. Never change `GITHUB_ID_SALT` after launch. It keys the hashes in `deleted_github_ids`, which stop a deleted account from coming back. A new salt matches none of them, so every deleted account could sign up again.
7. Check the site. `curl -s https://game.ailab.to/api/session` answers `{"player":null}`, and "Sign in with GitHub" in the browser reaches GitHub's authorize page for the new app.

### Roll back

Roll back the Worker to an earlier version from `worker/`, with the API token and account id in the environment or after `wrangler login`:

```sh
npx wrangler rollback
npx wrangler rollback <version-id> -m "<reason>"
```

The first lists the recent versions and asks which one. The dashboard does the same under Workers & Pages → us-game → Deployments → Rollback. A rollback changes the Worker's code and routes only. It never touches D1, so the migrations stay applied, and a migration must work for the Worker version before it. Add a column or a table in one deploy, and drop or rename in a later one. A rollback lasts only until the next push to `main`, so revert the bad commit on `main` as well.

### Read a failed deploy

```sh
gh run list -R ailabhq/us-game --workflow deploy.yml
gh run view <run-id> -R ailabhq/us-game --log-failed
gh run view <run-id> -R ailabhq/us-game --json jobs --jq '.jobs[0].steps[] | [.name, .conclusion] | @tsv'
```

The step that reads `failure` is the one that failed, and the steps after it read `skipped`.

- `Install wrangler` failed. The npm error is in the log. Start a new run with `gh workflow run deploy.yml -R ailabhq/us-game --ref main`. `gh run rerun` would deploy the old commit of that run, even when `main` has moved on.
- `Apply D1 migrations` failed. The log lists the migrations to apply and ends with "Migration <file> failed with the following errors". The deploy was skipped, so the Worker that served before still serves. Migrations the run applied before the failing one stay applied. Fix it with a new migration file, and never edit one that has been applied.
- `Deploy` failed with an authentication error. The token lacks a permission or its scope. Check step 1 of the operator's steps.
- `Deploy` failed on the custom domain. The zone `ailab.to` may already hold a DNS record for `game.ailab.to`, which Cloudflare then refuses to replace. Delete that record and run again.
- `Deploy` failed on the asset count. The site is over 20,000 files, the Free limit per version.
- The run never starts, or sits in "Queued". Another deploy holds the concurrency group, or the runner is busy. `gh api repos/ailabhq/us-game/actions/runners --jq '.runners[] | [.name, .status]'` shows the runner.

## Weekly schedule

Three workflows run the weekly cycle on the runner `john-usgame-1`, with `runs-on: [self-hosted, usgame]`. Each step is one `python3 -m game` command run from the checkout root, so a failed step is a failed command and its log is that command's output. A job that wrote nothing commits nothing, and starts a deploy only for a data commit an earlier job pushed and never deployed (below). Only a schedule or `workflow_dispatch` starts them, never a pull request, and each runs only on `main` of `ailabhq/us-game` and only while `GAME_LIVE` is `1`.

| Workflow, job | Cron (UTC) | ET in winter (EST, UTC-5) | ET in summer (EDT, UTC-4) | Runs |
|---|---|---|---|---|
| `game-turn.yml`, `turn` | `5 4-12 * * 1` | Sun 23:05, then Mon 00:05 to 07:05, every hour | Mon 00:05 to 08:05, every hour | `turn open`, `questions sync`, `feeds build --site "$WORKER_ORIGIN"` |
| `game-lock.yml`, `commit` | `*/20 4-12 * * 1` | Sun 23:00 to Mon 07:40, every 20 minutes | Mon 00:00 to 08:40, every 20 minutes | `lock commit`, `turn baselines` |
| `game-lock.yml`, `upgrade` | `35 * * * *` | every hour at :35 | every hour at :35 | `lock upgrade` |
| `game-prints.yml`, `prints` | `41 * * * *` | every hour at :41 | every hour at :41 | `prints poll`, `players export`, `settle`, `league build`, `feeds build --site "$WORKER_ORIGIN"` |

The 15-minute `game-prints` cadence around the 08:00 to 10:00 ET Releases is gone. `game-prints` runs once an hour at :41, as a measurement: `game-lock` and `game-turn` stay dense as the control, and after 24 hours the scheduled `game-prints` runs are counted against 24 slots. A Print waits for the next :41 run. The Worker trigger change replaces the GitHub schedule for all three.

The Lock is Monday 00:00 ET, which is 05:00 UTC in winter and 04:00 UTC in summer, and the Worker stamps it from 04:00 to 06:55 UTC. So the first hour after the Lock holds `game-turn` at 05:05 UTC in winter and 04:05 in summer, and `game-lock commit` at 05:00, 05:20 and 05:40 UTC in winter and 04:00, 04:20 and 04:40 in summer. The `game-turn` ticks after that one, hourly to 12:05 UTC, are retries: a run that was dropped or failed delays the Turn by an hour, and `turn open` is idempotent, so a tick after the Turn opened changes nothing. The `game-lock commit` runs after the first hour take a Lock that a stamp retry delivered late. A `lock commit` that runs before the Worker has stamped reports the Lock as waiting and exits 0, and the next run takes it. A `turn open` before the Lock finds the open Turn already open, and changes nothing. A run can start minutes late, and every command reads the real clock when it runs, so a late run does the same work.

### The Worker starts the runs

GitHub's own scheduler cannot be relied on for this. From 2026-11-29 13:17Z it created 6 scheduled runs of about 100 cron slots, each 14 to 57 minutes late, and `game-turn` none. So the Cloudflare cron `*/5 * * * *` in `worker/wrangler.toml` is the trigger, and the `schedule:` lines above stay as a second trigger. `scheduled()` in `worker/src/index.js` calls `stampLocks` only for `*/5 4-6 * * MON`, and for `*/5 * * * *` it calls `dispatchDue` in `worker/src/dispatch.js`. That file holds the one table of what starts when, in UTC, and a test checks that its crons are the ones in `wrangler.toml`.

| Workflow, inputs | Slots (UTC) |
|---|---|
| `game-prints.yml` | :10, :25, :40 and :55 from 12:00 to 16:59, and :10 in the other hours, every day |
| `game-lock.yml`, `job=commit` | :00, :20 and :40 from 04:00 to 12:59, Mondays |
| `game-lock.yml`, `job=upgrade` | :35, every hour |
| `game-turn.yml` | :05 from 04:05 to 12:05, Mondays |
| `game-watchdog.yml` | :50, every hour, every day |

Each slot is a POST to `/repos/ailabhq/us-game/actions/workflows/<file>/dispatches` with `{"ref":"main","inputs":{"tick":"true"}}`, plus `job` for `game-lock`, and the header `Authorization: Bearer ${GITHUB_DISPATCH_TOKEN}`. Only 204 counts. A slot that dispatches several workflows tries each, then throws if any failed, so the cron invocation shows red under Workers & Pages → us-game → Logs and the next slot tries again. A slot with the token unset throws too. `GITHUB_API_URL` is an optional Worker variable that moves the API base for a local test, `https://api.github.com` when unset.

A tick run has the title `<workflow> tick`, from `run-name` and the `tick` input of each workflow. A run from the schedule or by hand keeps GitHub's default title. A run the schedule and the cron both start is safe: both share the `game-writer` group, and a second run of a job that has nothing to do commits nothing.

`GITHUB_DISPATCH_TOKEN` is a fine-grained personal access token limited to `ailabhq/us-game` with the one permission Actions: read and write. Set it with `cd worker && npx wrangler secret put GITHUB_DISPATCH_TOKEN`. It expires on the date chosen when it was made. After that every dispatch answers 401 and each slot's cron invocation fails, and the game stops until a new token is set. Put the expiry in a calendar. To test the cron locally, run `npx wrangler dev --test-scheduled --var GITHUB_DISPATCH_TOKEN:x --var GITHUB_API_URL:http://127.0.0.1:<port>` against a fake server and `curl 'http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=*/5+*+*+*+*&time=<ms>'`.

### The `GAME_LIVE` switch

Every job starts with `if: github.repository == 'ailabhq/us-game' && github.ref == 'refs/heads/main' && vars.GAME_LIVE == '1'`, so with `GAME_LIVE` unset or any other value every job reads skipped and nothing touches the Worker, an agency or `main`.

```sh
gh variable set GAME_LIVE -R ailabhq/us-game --body 1       # on
gh variable delete GAME_LIVE -R ailabhq/us-game             # off; a job already running finishes
```

### Run a job by hand

A dispatch reads the real clock and needs `GAME_LIVE=1` too, and any ref but `main` skips.

```sh
gh workflow run game-turn.yml   -R ailabhq/us-game --ref main
gh workflow run game-lock.yml   -R ailabhq/us-game --ref main -f job=commit    # or -f job=upgrade
gh workflow run game-prints.yml -R ailabhq/us-game --ref main
```

Start a new run to repeat a job. `gh run rerun` checks out the commit of the old run, which is no longer the head of `main`.

### How data reaches production

A job that changed something under `web/data/game` runs the `commit-data` action (`.github/actions/commit-data`), which does these in order:

1. It fails when a command changed a file outside `web/data/game`.
2. It stages `web/data/game` without any path matching `turns/*/dump-*`, with two exceptions. `game-lock commit` also stages a new `dump-<lock>.json` and `.json.ots`, which `lock commit` writes once and never replaces. `game-lock upgrade` also stages a modified `dump-<lock>.json.ots`, which `lock upgrade` rewrites with its Bitcoin proof. Any other change to a dump path, a modified dump included, fails the job and stages nothing.
3. With nothing staged it commits nothing, and looks for a commit that was pushed and never deployed (below).
4. It commits as `github-actions[bot]`, with the run's URL in the message body, and pushes to `main`. If the push is refused, because `main` moved, it runs `git pull --rebase origin main` and pushes once more. A failed rebase or a second refusal fails the job. It never forces a push.
5. It starts `deploy.yml` on `main` with the REST call `POST /repos/ailabhq/us-game/actions/workflows/deploy.yml/dispatches`. Only HTTP 204 counts as started. Any other status, a redirect included, fails the job and prints the `gh workflow run deploy.yml` command to run. The token goes to `curl` as a config line on its stdin, so no `ps` listing shows it.

Step 5 is there because [GitHub does not start a workflow for an event that `GITHUB_TOKEN` causes](https://docs.github.com/en/actions/concepts/security/github_token), with the exception of `workflow_dispatch` and `repository_dispatch`. A push made with the job's token never reaches `deploy.yml`'s push trigger, and a dispatch does. The job holds `contents: write` and `actions: write`, which the dispatch call needs, and `actions: write` includes reading the runs. `deploy.yml` keeps its own triggers, its guard and its `deploy` concurrency group. A dispatched deploy checks out the head of `main`, which holds the data commit, and a deploy waiting behind another carries every commit before it. Data commits made with `GITHUB_TOKEN` start no `ci` run either.

A job that dies after its push and before its dispatch leaves a commit on `main` that no deploy was started for, and the next job finds a clean tree. So with nothing staged step 3 also asks `GET /repos/ailabhq/us-game/actions/workflows/deploy.yml/runs?branch=main&per_page=1` for the newest `deploy.yml` run on `main`. When that run's `head_sha` is `HEAD`, nothing starts. When it is an ancestor of `HEAD` (the job deepens its shallow clone by 100 commits to see), and `HEAD` changes a file under `web/` or `worker/` since it, step 5 runs for `HEAD`. A `head_sha` that `HEAD`'s last 100 commits do not hold cannot be compared, and starts a deploy too, which is harmless. A lookup that fails, or a repository with no `deploy.yml` run on `main`, prints a warning or a note and leaves the job green. A deploy run that failed is not started again, because it is the newest run: the log of the failed run says why, and `gh workflow run deploy.yml` starts a new one.

A job that failed after its recording step still commits. `game-prints` commits what `prints poll` recorded when `players export`, `settle`, `league build` or `feeds build` failed after it, and `game-lock commit` commits what `lock commit` wrote when `turn baselines` failed, with `if: ${{ !cancelled() && (steps.<id>.outcome == 'success' || steps.<id>.outcome == 'failure') }}` on the commit step. A Print is stamped with the time it was first seen, so a recording thrown away and fetched again would carry a later `first_seen_at`. The job reads failed afterwards, because the step that failed fails it. A step that fails writes each file whole or not at all, because every `game` command writes a `.tmp` beside the file and renames it, and `tests/game/test_atomic_writes.py` makes the Nth write of `settle`, `league build`, `feeds build`, `players export` and `turn baselines` fail in turn and compares every file with the folder before and after a full run. `settle` writes one `scores.json` per Turn, so a Turn it refuses after an earlier one was written leaves that one whole, and `league build` computes the whole League before it writes its first file. A `.tmp` that a crash left behind is never staged: `commit.sh` excludes `*.tmp`.

The three workflows share the concurrency group `game-writer` with `cancel-in-progress: false`, so one of them writes to `main` at a time and a running job is never cancelled. GitHub keeps [one pending run per group](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) and cancels an older pending run when a newer one queues, so a run that waits behind a running job while another run is already waiting is dropped, and the next cron run does its work. Every command is safe to run again.

### Secrets and variables

Secrets: `WORKER_ORIGIN`, `OPS_TOKEN`, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The game workflows read the first two, and `deploy.yml` the last two. `OPS_TOKEN` holds the same value as the Worker's secret of that name, and only `questions sync` and `players export` get it.

Variables: `GAME_LIVE` and `GAME_CONTACT_EMAIL`. The second becomes the contact in the User-Agent of every request to an agency, so it must be an address someone reads.

`GITHUB_TOKEN` is the job's own token. No step prints a secret, and GitHub masks one that appears in a log.

### The watchdog

The failure reporter sees a run that fails. It cannot see a dead runner: every run waits for it, GitHub cancels a waiting run when the next one queues, and the runs read cancelled, not failed. On 2026-12-01 to 2026-12-03 the runner was offline and 23 `game-prints` ticks were cancelled with no issue and no alert. So `game-watchdog.yml` alerts on the outcome, the time since the last successful `game-prints` run.

The Worker dispatches it at :50 every hour (the table above), by `workflow_dispatch` with `tick=true`. It runs on `ubuntu-latest`, a GitHub-hosted runner, so it does not wait on the runner it watches, and it is outside the `game-writer` group, in its own group `game-watchdog`. It checks out `main` only, holds `contents: read`, `actions: read` and `issues: write`, and uses `GITHUB_TOKEN`. Like the game jobs it runs only while `GAME_LIVE` is `1`, because a game that is switched off is not an outage. The job runs `python3 scripts/game_watchdog.py`, which reuses the API calls of `scripts/game_failure_issue.py`.

It reads `GET /repos/{repo}/actions/workflows/game-prints.yml/runs?status=success&per_page=1`, the newest run with the conclusion success, whatever started it, and takes the age from its `updated_at`. The threshold is 3 hours, and the `threshold_hours` input of a manual dispatch overrides it.

| State | What it does |
|---|---|
| Newest success older than the threshold, or none, no open issue | Opens `game-prints: no successful run for <N>h`, label `needs-triage`, where `<N>` is the whole hours at that moment. With no success on record the title ends `on record` |
| Same, issue open | Comments on it, so an outage is one issue with a comment per hourly run |
| Newest success inside the threshold, issue open | Comments that `game-prints` recovered, and closes the issue |
| Newest success inside the threshold, no issue | Nothing |

The issue body holds the age, the URL of the last success, the count of the runs since it by conclusion (`cancelled 23, queued 1`), and the line that a cancelled run means it waited for the runner. The title keeps the hours it was opened with, and each comment has the current age. An issue is found by the title prefix `game-prints: no successful run`, so a person who renames it ends the thread, and the next hourly run opens a new one.

To test a threshold without waiting for an outage, run `gh workflow run game-watchdog.yml -R ailabhq/us-game --ref main -f threshold_hours=0`. That opens a real issue, since every success is older than 0 hours, and the next run at the real threshold closes it.

It depends on the Worker's cron to start it, so a Worker that stops dispatching also stops the watchdog. The same `GITHUB_DISPATCH_TOKEN` expiry stops both. A run of the watchdog that fails reads red and nothing reports it. It runs from `main` only, so a change to it is proven after it merges.

### Read a failed run

A scheduled run that fails opens a GitHub issue, so the red run does not wait for someone to look. `game-failure-issue.yml` starts when `game-prints`, `game-lock` or `game-turn` completes, and its one job `report` runs only when the run failed and either a schedule started it or it is a tick, a `workflow_dispatch` run whose title (`display_title`) is `<workflow> tick`. The Worker's cron makes ticks (Weekly schedule). A dispatch by hand, whose title is another, a cancelled run and a success report nothing. The job runs `python3 scripts/game_failure_issue.py`, which calls the REST API with `urllib` and `GH_TOKEN`, because the runner has no `gh`. It reads the failed job and its first failing step from `GET /repos/{repo}/actions/runs/{id}/jobs`, and the last 25 lines of that step from the job log, a 302 to a blob URL that is fetched without the token. The issue is titled `<workflow>: scheduled run failed`, carries the label `needs-triage`, and holds the run URL, the failing step and those lines. While an issue with that title is open, the next failed run of that workflow adds a comment to it and opens nothing, so a failure that repeats every 15 minutes is one issue. Close the issue once the cause is fixed, and the next failure opens a new one. The workflow is its own file, and not a step in each job, because a job's log is a 404 until the job ends, and `issues: write` goes to this job alone. It runs from `main` only, so a change to it is proven after it merges. A run killed with the runner never reports.

```sh
gh run list -R ailabhq/us-game --workflow game-prints.yml --limit 10
gh run view <run-id> -R ailabhq/us-game --log-failed
gh run view <run-id> -R ailabhq/us-game --json jobs --jq '.jobs[] | .name, (.steps[] | [.name, .conclusion] | @tsv)'
```

The step that reads `failure` failed. The steps after it read `skipped`, except `Commit and deploy` in `game-prints` and in `game-lock commit`, which still runs once `Record the Prints that are due` or `Copy each passed Lock's dump and .ots` ran, so what they recorded is committed and deployed and the job still reads failed. In `game-turn` and `game-lock upgrade` the commit follows the others, so a failure before it means nothing was committed (`upgrade` commits first and fails after). Its log is the command's own output, ending in the line that names the cause.

| Step that failed | What it means |
|---|---|
| `Open the next Turn`, `Write the Turn's Baselines` | A source's page did not answer or parse, `postponements.json` names a Release no schedule lists, or the Turn has no packet and the line says to run `turn open` first. A line `turn baselines <turn>: skipped, a source is down` is no failure: an earlier run wrote the Turn's `baselines.json`, and the next run retries. |
| `Send its Questions to the Worker`, `Export the Players` | The Worker refused or could not be reached. `401 bad_token` means the repo secret `OPS_TOKEN` differs from the Worker's, and `409` means a Question changed after its Lock. |
| `Copy each passed Lock's dump and .ots` | A line reading `refused` means a dump and its `.ots` do not match. Nothing is written or replaced for that Lock, and it needs a person. The dumps of the other Locks are committed. |
| `Record the Prints that are due` | A line `prints poll <source>: …` names the source that failed. Its Questions stay pending, and the next run tries again, which downloads that source's flat file again, because a source that failed keeps no version in `fetch-state.json`. Every other source's recording is committed, with its version, and the job reads failed. A line `waiting: <file> not republished since <Last-Modified>` is no failure: BLS has not published the file for this Release yet, or this run already downloaded this version, and the exit is 0. Nor is `turn refresh <turn>: skipped, a source is down`: the next run retries. A line `turn refresh <turn>: a source has been down since <instant>` is: no refresh for 6 hours, so open the site it names. |
| `Settle the Turns` | `settle` refused a Turn, as the settle rules above say: a dump that does not match its `.ots`, a missing `players.json`, or a Print that does not check out. |
| `Upgrade the pending .ots files` | A calendar failed. What the command wrote was committed first, and the job fails after. |
| `Commit and deploy` | The log says which rule held. `outside web/data/game` or `may not stage these dump paths` means a command wrote where none should. `the rebase onto main failed` or `the second push was refused too` means the data is not on `main`, so start a new run. `the deploy was not started (HTTP <status>)` means the data is on `main` and the log prints the `gh workflow run deploy.yml` command to run. |

A run that never starts, or sits queued, waits for the runner or for another game job. `gh api repos/ailabhq/us-game/actions/runners --jq '.runners[] | [.name, .status, .busy]'` shows the runner.

A runner that is offline shows as cancelled `game-prints` ticks and nothing else, because a waiting run is cancelled by the next one. The watchdog opens `game-prints: no successful run for <N>h` after 3 hours (The watchdog).
