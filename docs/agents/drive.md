# Drive the running site

A live lane boots the site from a checkout of the PR head and drives it with Playwright. This file lists the commands, the ports and the page handles a lane uses. A PR that adds something a lane must boot, such as the Worker or the `game` pipeline, adds its section here.

## Ports

| Port | Server |
|---|---|
| 8765 | The site from `web/`, run by `python3 -m pipeline serve`. |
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
| `python3 -m game eligible [--source <name>] [--now <ISO>] [--ledger <dir>]` | Prints one line per Series in the ledger, eligible or the reason it isn't, then a count. A Series is discontinued when its source module or its ledger header says so, and the source module's reason wins. `baselines` and the `turn` commands read it the same way. |
| `python3 -m game ledger record <series_id> <period> <value> [--now <ISO>] [--release <id>] [--ledger <dir>]` | Adds a first Print with `first_seen_at` set to `--now`. A different value for a recorded period exits 1 and leaves the file unchanged. The same value again changes nothing. |
| `python3 -m game fetch <source> [--now <ISO>] [--ledger <dir>] [--offline] [--raw <dir>]` | Records the Prints on the source's latest pages and prints `<source>: <n> Series, <k> new Prints`. A Print the ledger already holds is not recorded again. A Print keeps its release time as `first_seen_at` only when no Lock, a Monday 00:00 ET, passed between that release and the fetch. Otherwise it is first seen at the fetch time. A late fetch then never changes what the ledger held at a passed Lock, so the Baselines frozen at that Lock still rebuild from the ledger (#24 item 3). |
| `python3 -m game backfill <source> [--now <ISO>] [--ledger <dir>] [--offline] [--raw <dir>]` | Records the source's first-Print history at the agency's release times, with the same summary line. It builds the history before launch only. After launch, `fetch` fills a gap. |
| `python3 -m game schedule <source> [--now <ISO>] [--offline] [--raw <dir>]` | Lists the source's next 5 Releases at or after `--now`, in ET and UTC. Exits 1 when none is scheduled. |

`--now` is an ISO instant with a time zone, such as `2026-12-07T05:00Z`, and defaults to the current time. It is the only way to move the pipeline's clock. `--ledger` defaults to `web/data/game/series`, which holds the committed ledger files, the 19 EIA Series so far.

A monthly period is written `2026-11`. A weekly period is its week-ending date, such as `2026-11-28`. A weekly Series names the weekday its weeks end on in its ledger header's `week_ends`, and the ledger refuses a period that ends on any other day. EIA weeks end on Monday and claims weeks on Saturday. The ledger and `score` also refuse `nan` and `inf`.

A ledger file has three keys. `series` is the Series header. `evidence` maps each page's sha256 to `{"url", "fetched_at"}`, once per page body. `prints` lists every version of every Print, one per line, and a Print's `evidence` is the sha256 of its page. When a page with the same bytes is fetched again, the file keeps the first URL and fetch time. `Ledger.load` refuses a Print that cites a sha256 the file lacks, and evidence that no Print cites, so `save` after `load` writes the same bytes.

### Sources and saved pages

`fetch`, `backfill` and `schedule` take a source name, the module's name in `game/sources/`. An unknown name exits 1 and lists the known ones. A failed request, a page the source can't parse, such as one with a missing table, or a Print the ledger refuses as malformed, such as a week ending on the wrong weekday, exits 1 and writes no ledger file.

A Print whose reading differs from the one the ledger holds is an errata candidate, not a failure. The ledger keeps its first Print, because only an erratum changes one. The command prints `errata candidate: <series> <period>: …` to stderr for each, records the other Prints, and ends its summary line with `, <c> errata candidates`.

A live run makes one request at a time, 1 second apart, with a User-Agent that carries a contact email. The email comes from `GAME_CONTACT_EMAIL`. When that variable is unset, it is the development address `131272511+fnefh@users.noreply.github.com`. A request that the server resets, that times out, or whose body is cut off is tried again after 5, 15 and 45 seconds, and each retry is logged. An HTTP error status is not retried. The run logs each request's size and time to stderr, and saves every page with its fetch time under `--raw <dir>/<source>/`, which defaults to `data/raw/game` and is ignored by git. `--offline` makes no request. It reads the saved pages from `--raw`, which then defaults to `tests/fixtures/game/raw`. An offline run over the pages a live run saved writes the same ledger files byte for byte.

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

An agency's CDN can inject a script that holds the requesting machine's IP address into a page, and EIA's does for some history pages. So a page's sha256 can differ between two fetches of the same data, and a saved page under `data/raw/game` can hold your IP address. Check a page with `grep clientip` before you commit it as a fixture.

A source module exports four names, and the commands call them like this:

| Name | Shape |
|---|---|
| `SERIES` | A sequence of `Series`, each naming the module as its source. |
| `fetch_latest(now, get)` | Returns the Prints on the latest pages as a list of `Print`. |
| `backfill(now, get)` | Returns the first-Print history as a list of `Print`. |
| `schedule(now, get)` | Returns a list of `Release(id, at, period, series)`. `period` is the reference period that the Release first publishes, and `series` is the tuple of Series ids it covers, at least one. A Turn asks each Series for the period whose first scheduled Release falls in its week (#24 item 2). The command keeps the Releases at or after `now` and sorts them. |

`now` is the `--now` instant in UTC. `get(url)` returns a `game.raw.Raw` with `url`, `body` bytes and `fetched_at`, and `raw.evidence` is the Print's evidence. The command records the returned Prints into the ledger, so a source never writes a file. It also rewrites a ledger's header when the module's `Series` changed.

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
| `python3 -m game turn baselines [--now <ISO>] [--ledger <dir>] [--data <dir>] [--offline] [--raw <dir>]` | For the Turn whose week holds `--now`, which has locked, writes `turns/<turn>/baselines.json` with Naive, its period L, seasonal year and `years_back`, Spread and `scale` for each Question, rebuilt from the ledger as of `lock_at`. A Question whose Series is discontinued gets `{"id", "void", "scale"}` instead, because #6 makes it Void for every Player and Baseline, and the command prints `<question>: Void, <reason>` for it. |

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

A Question's id is `<series id>/<period>`, such as `EIA-CA/2026-12-07`. It asks the period that its Release first publishes. The packet holds `turn`, `lock_at`, `as_of`, `seed`, `featured`, `releases` and `questions`. Each Release lists its id, time, period, every Series it publishes, number of Questions and its eligible Series. Each Question holds the Series header, the period, its Release's id and time, `scale`, `naive`, `spread` and `history`. `history` lists each period's first Print seen at `--now`, from 3 years before the period on, and at least 36 with a value. An erratum does not replace a first Print there, though Naive and Spread read the corrected value. `naive.years_back` is 1 when the seasonal change comes from last year. Compare it, not `seasonal_year`, because a week ending 30 or 31 December takes its year-ago stretch from its own calendar year.

The draw follows #24 items 7 and 8. A Series is eligible when neither the source registry nor its ledger file's header marks it discontinued, the ledger has not printed the period, and it has Baselines for the period from the Prints seen at `--now`. A Series with population 0 is not on the map and is never drawn. With k Releases in the week, each gets `10 // k` Questions and the earliest ones get one more each until the slate holds 10. A Release with fewer eligible Series than its share passes the rest to the others, earliest first. With more than 5 Releases, the 5 whose ids have the highest `u` from the seed stay. Within a Release the highest keys win, where `key = u ** (1 / population)` and `u = int(sha256(seed + id)[:13], 16) / 16**13`. `web/data/game/series.json` holds each Series' population, so a script can rerun the draw from the packet's seed and its Releases' eligible lists.

An operator file changes a Turn only when it is committed before the command runs:

- `featured/<turn>.json` is `{"featured": [<series id>, ...]}`, at most 2. Each featured Series replaces the drawn Series with the lowest key in its own Release, and the packet's `featured` lists `{"series", "replaces"}`. A third entry, a Series that is not eligible this Turn, or one the draw already picked exits 1 and writes nothing.
- `postponements.json` lists `{"release", "at", "announced_at"}`. A command counts an entry only once `--now` reaches its `announced_at`. When the delay was announced before the Lock of the Turn whose packet holds the Release, its Questions leave that Turn. `turn refresh` marks them `moved_to`, and `turn baselines` skips them. The Turn whose week holds `at` carries them on top of its 10, with `carried_from`, the same `scale`, and Naive at its own Lock. A delay announced after the Lock leaves the Questions in their Turn.
- A postponed Release is the (Series, period) pairs it publishes, not its id, because a source renames a delayed Release after its new date. EIA's schedule names the delayed week `eia-2026-12-16` once its holiday table lists the delay. The Release keeps the id the file gives and sits at the file's `at`. A Release the schedule lists for the same Series and period gives way to it, so the period is never drawn twice. When the schedule shows another date than the file, the file wins. To follow the source's date, change `at`.
- Every `turn` command, including `turn open` on a Turn already open, checks every entry, announced yet or not. The id must be in the schedule as of `--now`, in a written packet's `releases`, or in the schedule as of `announced_at`. Otherwise the command exits 1 and writes nothing. So `turn refresh` and `turn baselines` read the schedule and take `--offline` and `--raw`. Once the source's page shows the delay, an entry for a Release that no packet holds yet fails this check. The schedule already places that Release at its new date, so delete the entry.
- A source can rename a delayed Release before `postponements.json` records the delay. `turn refresh` and `turn baselines` then exit 1 when the schedule lists a Series and period of their Turn's packet under another id, and `turn open` does the same for the Releases it would draw. The message names both ids. Add the old id with its new time and the time the source announced the delay, then run the failed command again. The Questions then leave the Turn before it settles. When the entry lands after the Lock, rerun `turn baselines` for the locked Turn before `turn open`. It skips the moved Questions and marks them `moved_to` in the locked packet, because `turn refresh` no longer runs there. `turn open` will not carry Questions that the earlier packet does not mark `moved_to`, and its message gives the `turn baselines` command to run first.
- An entry may not move Questions that a written `baselines.json` already settles. That happens when the rename shows up only after the Turn's Baselines were written. Every `turn` command then exits 1 and asks for `announced_at` at that Turn's Lock or later. With that time, the Questions stay settled in their Turn and the later Turn does not draw them.

`tests/fixtures/game/turns/` holds operator files for 2026-W50 on the committed EIA ledger. `featured-two/2026-W50.json` swaps in EIA-TX and EIA-WA, which the draw does not pick. `featured-three/2026-W50.json` lists three. `postponements.json` moves `eia-2026-12-08` to Wednesday 16 December, announced on 3 December. Copy one into the `--data` copy before `turn open`.

### Run a command in tmux

Run each command in its own tmux window, then save the pane:

```sh
tmux -L <lane> new-session -d -s game -c "$PWD"
tmux -L <lane> send-keys -t game 'python3 -m game baselines FX-NSA-M --now 2026-12-07T05:00Z --ledger tests/fixtures/game/ledger; echo "exit $?"' Enter
tmux -L <lane> capture-pane -p -t game > /tmp/swarm-<pr-id>/worker-<n>/<slug>.txt
```
