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
| `python3 -m game eligible [--source <name>] [--now <ISO>] [--ledger <dir>]` | Prints one line per Series in the ledger, eligible or the reason it isn't, then a count. |
| `python3 -m game ledger record <series_id> <period> <value> [--now <ISO>] [--release <id>] [--ledger <dir>]` | Adds a first Print with `first_seen_at` set to `--now`. A different value for a recorded period exits 1 and leaves the file unchanged. The same value again changes nothing. |
| `python3 -m game fetch <source> [--now <ISO>] [--ledger <dir>] [--offline] [--raw <dir>]` | Records the Prints on the source's latest pages and prints `<source>: <n> Series, <k> new Prints`. A Print the ledger already holds is not recorded again. A Print keeps its release time as `first_seen_at` only when no Lock, a Monday 00:00 ET, passed between that release and the fetch. Otherwise it is first seen at the fetch time. A late fetch then never changes what the ledger held at a passed Lock, so the Baselines frozen at that Lock still rebuild from the ledger (#24 item 3). A source that sets `VOIDS_TO_DISCONTINUE` to N gets one more rule, in `fetch` and `backfill` alike. A Series whose latest N Prints are Voids is `discontinued` in its ledger header, with the reason `not listed after <last period with a value>`, and takes no further Void. Its next value clears the flag, and a rerun changes nothing. A reason the source declares always wins. |
| `python3 -m game backfill <source> [--now <ISO>] [--ledger <dir>] [--offline] [--raw <dir>]` | Records the source's first-Print history at the agency's release times, with the same summary line. It builds the history before launch only. After launch, `fetch` fills a gap, as far back as its source re-reads, such as the last 3 months for `census_permits`. |
| `python3 -m game schedule <source> [--now <ISO>] [--offline] [--raw <dir>]` | Lists the source's next 5 Releases at or after `--now`, in ET and UTC. Exits 1 when none is scheduled. |

`--now` is an ISO instant with a time zone, such as `2026-12-07T05:00Z`, and defaults to the current time. It is the only way to move the pipeline's clock. `--ledger` defaults to `web/data/game/series`, which holds the committed ledger files, one per Series.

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
