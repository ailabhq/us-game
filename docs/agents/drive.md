# Drive the running site

A live lane boots the site from a checkout of the PR head and drives it with Playwright. This file lists the commands, the ports and the page handles a lane uses. A PR that adds something a lane must boot, such as the Worker or the `game` pipeline, adds its section here.

## Ports

| Port | Server |
|---|---|
| 8765 | The site from `web/`, run by `python3 -m pipeline serve`. |
| 8787 | The site and the API from one Worker, run by `npm run --prefix worker dev`. |
| 8799 | Pristine usaciv `web/`, the baseline for regression and perf lanes. |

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

	Two names clash when their `display_key` is equal. The key is the name after NFKC, removing U+FE0E and U+FE0F, collapsing whitespace, trimming, `toUpperCase()` and then `toLowerCase()`, so `Ada ❤` and `Ada ❤️` clash. A clash answers 409 `name_taken`. "Naive", "Spread", "mmf ensemble" and every name whose key starts with "deleted player", such as "Deleted player9", answer 409 `name_reserved`.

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

A refused sign-in also answers 302, with no session cookie. The redirect target carries the reason:

| Reason | Query on the target |
|---|---|
| The account is younger than 90 days | `signin_error=account_too_new&joins_at=<created_at + 90 days, ISO 8601>` |
| The GitHub id belongs to a deleted account | `signin_error=account_deleted` |
| The visitor denied access on GitHub | `signin_error=access_denied` |

A callback whose `state` differs from the `oauth_state` cookie answers 403 `{"error":"state_mismatch"}`. Other errors are JSON `{"error":"<code>"}` with these codes:

| Status | Codes |
|---|---|
| 401 | `no_session`, `bad_token` |
| 403 | `forbidden`, `state_mismatch`, `oauth_failed`, `account_deleted`, `not_owner` |
| 404 | `not_found`, `no_player` |
| 409 | `name_taken`, `name_reserved`, `already_registered`, `agent_limit`, `agent_retired`, `locked`, `conflict` |
| 422 | `bad_body`, `invalid_name`, `bad_account`, `bad_callback`, `bad_dev_now`, `attestation_required`, `bad_question`, `duplicate_question`, `bad_query`, `bad_owner`, `bad_forecast`, `model_required`, `bad_model`, `bad_rationale` |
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

Rotate and retire on another owner's Agent answer 403 `not_owner`. An id that names no Agent answers 404 `not_found`. Account deletion retires every Agent of the owner and revokes their tokens.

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

4. Register an operator-run Agent under a human Player, the only way to take the name "mmf ensemble". "Naive", "Spread" and "Deleted player …" stay reserved here too:

	```sh
	curl -s -X POST -H "$ops" -H 'Content-Type: application/json' \
		-d '{"owner":"<human player id>","name":"mmf ensemble"}' "$base/api/ops/agents"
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

2. Run the stamp. The Worker exports a `scheduled` handler for the Cron Trigger `*/5 4-6 * * 1` that P24 declares (#22). Each run stamps every Lock whose `lock_at` is at least one minute before the run's scheduled time and that has no row in `lock_stamps`. The minute lets a write that passed the Lock check just before `lock_at` reach D1 before the dump is read. Locally, set the scheduled time in milliseconds since the epoch:

	```sh
	curl -s "$base/cdn-cgi/handler/scheduled?cron=*/5+4-6+*+*+1&time=$(( $(date -u -j -f %Y-%m-%dT%H:%M:%SZ 2026-12-07T05:05:00Z +%s) * 1000 ))&format=json"
	```

	The answer is `{"outcome":"ok","noRetry":false}`. `wrangler dev --test-scheduled` also opens `/__scheduled?cron=…`, which runs at the real clock and ignores `time`. A run takes the dump's sha256 and POSTs it to `/digest` on every calendar in parallel. It drops every answer the reference `ots` client would refuse on its own: operation arguments and results over 4,096 bytes, an operation repeated under one fork, or a pending attestation whose URI is over 1,000 bytes or holds a character the client refuses. It is stricter than the client in two ways. It drops a reply over 16 KiB and any attestation that is not pending. It then joins the answers under one fork in calendar order and skips an answer whose leading operation equals one in an answer it already kept, because the client refuses that repeat too. Every `.ots` file it stores therefore passes `ots info`. It needs at least two kept answers, then stores the digest and the `.ots` file in `lock_stamps`. With fewer it stores nothing and the run fails, so the next run tries again. A run that finds no Lock to stamp sends no request. The tests pin `OTS_CALENDARS` to the empty string, so a list in `worker/.dev.vars` never reaches them.

	The calendars are `https://a.pool.opentimestamps.org`, `https://ots.btc.catallaxy.com`, `https://b.pool.opentimestamps.org` and `https://a.pool.eternitywall.com`. Set `OTS_CALENDARS` in `worker/.dev.vars` to a comma-separated list of origins to send the digest elsewhere, such as a stub server for a perf probe. A live lane POSTs only digests of its own test dumps.

3. Fetch the `.ots` file. It is 404 until the stamp has run:

	```sh
	curl -s -H 'X-Dev-Now: 2026-12-07T05:05:00.000Z' "$base/api/locks/20261207T0500Z/ots" -o dump.json.ots
	```

	`ots info dump.json.ots` from `pip install opentimestamps-client` in a throwaway venv prints the file's sha256, equal to the dump's, and one `PendingAttestation` per calendar that answered. It names the calendar servers behind the pools, such as `alice.btc.calendar.opentimestamps.org` and `finney.calendar.eternitywall.com`, not the four origins above.

The stamp writes `lock_stamps`.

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

The page is ready when `#loading` is gone and `window.__app.extensions` is set. Core sets `window.__app` before the extensions install. To act on the `extensions` event, add an init script with `page.add_init_script` that waits for `window.__app` and then calls `__app.on("extensions", fn)`.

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

## Run the game pipeline

The `game` package is the game's pipeline. It uses only the standard library and needs no server. Run every command from the checkout root. `python3 -m game --help` lists the commands.

| Command | What it does |
|---|---|
| `python3 -m game baselines <series_id> --now <ISO> [--ledger <dir>]` | Prints Naive with its period L and seasonal year, Spread's low and high, and `scale` for the period after the latest Print seen at `--now`. Exits 1 with an `ineligible:` line when the Series can't be asked. |
| `python3 -m game score --low <l> --median <m> --high <h> --print <y> --naive <n> --scale <s>` | Prints the Score, Naive's Score and the Points for one Forecast. `--print void` scores a Void Print, which earns 0 Points. |
| `python3 -m game eligible [--source <name>] [--now <ISO>] [--ledger <dir>]` | Prints one line per Series in the ledger, eligible or the reason it isn't, then a count. |
| `python3 -m game ledger record <series_id> <period> <value> [--now <ISO>] [--release <id>] [--ledger <dir>]` | Adds a first Print with `first_seen_at` set to `--now`. A different value for a recorded period exits 1 and leaves the file unchanged. The same value again changes nothing. |

`--now` is an ISO instant with a time zone, such as `2026-12-07T05:00Z`, and defaults to the current time. It is the only way to move the pipeline's clock. `--ledger` defaults to `web/data/game/series`, which holds no Series until the source PRs add them.

A monthly period is written `2026-11`. A weekly period is its week-ending date, such as `2026-11-28`.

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

### Run a command in tmux

Run each command in its own tmux window, then save the pane:

```sh
tmux -L <lane> new-session -d -s game -c "$PWD"
tmux -L <lane> send-keys -t game 'python3 -m game baselines FX-NSA-M --now 2026-12-07T05:00Z --ledger tests/fixtures/game/ledger; echo "exit $?"' Enter
tmux -L <lane> capture-pane -p -t game > /tmp/swarm-<pr-id>/worker-<n>/<slug>.txt
```
