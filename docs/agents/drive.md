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
| `python3 -m game fetch <source> [--now <ISO>] [--ledger <dir>] [--offline] [--raw <dir>]` | Records the Prints on the source's latest pages and prints `<source>: <n> Series, <k> new Prints`. A Print the ledger already holds is not recorded again. A Print keeps its release time as `first_seen_at` only when no Lock, a Monday 00:00 ET, passed between that release and the fetch. Otherwise it is first seen at the fetch time. A late fetch then never changes what the ledger held at a passed Lock, so the Baselines frozen at that Lock still rebuild from the ledger (#24 item 3). |
| `python3 -m game backfill <source> [--now <ISO>] [--ledger <dir>] [--offline] [--raw <dir>]` | Records the source's first-Print history at the agency's release times, with the same summary line. It builds the history before launch only. After launch, `fetch` fills a gap. |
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

An agency's CDN can inject a script that holds the requesting machine's IP address into a page, and EIA's does for some history pages as `clientip`. BLS's older pages hold the address of the machine that fetched them, or of the Wayback Machine that archived them, in a `var fsr$ip = '…'` script variable. So a page's sha256 can differ between two fetches of the same data, and a saved page under `data/raw/game` can hold an IP address. Check a page with `grep -E 'clientip|fsr\$ip'` before you commit it as a fixture.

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

BLS answered 403 to the machine that built this ledger (Akamai "Access Denied"), for `www.bls.gov` and `download.bls.gov`, and to a browser User-Agent as well as the contact one. `api.bls.gov` answered 200, so `python3 -m game.sources._bls check` runs there. A 403 exits 1 with `BLS answered 403 Forbidden for <url>. BLS blocks robots whose User-Agent gives no way to contact their owner (https://www.bls.gov/bls/pss.htm, #24 item 26). This run sent User-Agent: <agent>. A 403 to a User-Agent that does give a contact means BLS blocks this host or network.`. The committed ledger comes from Wayback Machine copies instead. `python3 tests/seed_bls_wayback.py <backfill|fetch|schedule> bls_laus [--now <ISO>]` runs a step with a getter that reads each bls.gov URL from its Wayback `id_` capture, which replays the bytes BLS served. It saves each page under its bls.gov URL in `data/raw/game/bls_laus/`, with the capture time as its fetch time and the capture URL as `wayback` in its `.meta.json`. It skips a capture that the crawler cut short. The Wayback Machine's rate limit holds it to about 3 pages a minute, so seeding every release takes hours. The source code itself requests only bls.gov.

To rebuild the committed ledger, run the two steps offline over the saved pages into an empty folder:

```sh
python3 -m game backfill bls_laus --offline --raw data/raw/game --ledger /tmp/laus --now 2026-11-27T18:00Z
python3 -m game fetch bls_laus --offline --raw data/raw/game --ledger /tmp/laus --now 2026-11-27T18:00Z
```

The two runs print `bls_laus: 438 Series, 94655 new Prints` and `bls_laus: 3581 Series, 3530 new Prints`, and `/tmp/laus` then matches `web/data/game/series/LA*.json` byte for byte. Only the pages the committed files came from rebuild them. A Print's evidence holds its page's URL and capture time, so `https://web.archive.org/web/<capture time as YYYYMMDDhhmmss>id_/<url>` returns the page with the same sha256. A new seed can pick newer captures of the archive indexes and the flat files, which add months and change fetch times.

`tests/fixtures/game/raw/bls_laus/` holds both archive indexes, both schedule pages, the 3 newest archived releases of each kind, the state releases for December 2007, July 2013 (the afternoon release), September 2025 and November 2025, and the metro releases for December 2007 and November 2025. A page's `fsr$ip` address is set to 0.0.0.0, and its `.meta.json` says so. Its two flat files keep only the declared Series' rows for the files' last 3 months, and for October 2025 if the file reaches it, and their `.meta.json` lists the months kept. `fetch bls_laus --offline` and `schedule bls_laus --offline` run from them. `python3 tests/make_bls_fixtures.py` copies them from a seeded `data/raw/game/bls_laus`.

### BLS CES payrolls

Source `bls_ces` holds total nonfarm employees, in thousands of jobs with 1 decimal, for the 50 states and DC and 387 metros. A Series id is BLS's own series id. States are seasonally adjusted, such as Ohio's `SMS39000000000000001`. Metros are not seasonally adjusted, such as Columbus's `SMU39181400000000001`. The 438 Series are the places and populations of `bls_laus`, so 6 carry population 0, the places outside usaciv's map data. BLS files Davenport under Iowa (19), not Illinois, so its id is `SMU19193400000000001`. The ledger files are `web/data/game/series/SM*.json`, 438 files and 35,471,758 bytes. State NSA payrolls (table 4) are not declared.

Every CES Print belongs to the state release, `bls-state-<month>`, and no `bls-metro-` Release carries a CES Series. A metro's Print is first seen at the state release when that release's archived page says "Employment data from the CES program for states and metropolitan areas are available online". BLS first put the sentence on its March 2013 state release, and 61,452 metro Prints are dated at a state release. The other 21,640 metro Prints are dated at the metro release. 7 Wayback copies of the Alabama flat file `sm.data.1.Alabama` were each taken between a state release and its metro release. Each already held the month for all 12 Alabama metros, and its 84 metro values equal the ledger's first Prints. Each copy is 2 to 10 days after the state release, so they show the metros online before the metro release and not at the state release hour. No copy exists for 2013 to 2016.

| Command | What it does |
|---|---|
| `python3 -m game fetch bls_ces` | 11 requests and 333,716,060 bytes at `--now 2026-11-27T18:00Z`, of which the flat file `sm.data.0.Current` is 326,420,655. It reads both archive indexes, the state schedule page, the 3 newest archived state and metro releases, and the flat file. A month is recorded only if its state release is out at `--now` and at the file's fetch time. A metro is recorded at the state release if that page puts it online, otherwise after its metro release. A second run prints `bls_ces: 438 Series, 0 new Prints`. |
| `python3 -m game backfill bls_ces` | 449 requests, the 2 archive indexes and every archived release up to `--now`, 224 state and 223 metro releases from January 2008. It records 94,618 Prints, the first Print of every month from December 2007. |
| `python3 -m game schedule bls_ces --now <ISO>` | 1 request, the state schedule page. It prints the next 5 state Releases at or after `--now`, which carry all 438 Series. |

A flat file that lacks a state, or a metro after its metro release, exits 1 naming the rows, because a Void is permanent. A metro that is absent before its metro release is skipped. `bls_ces.ABSENT` lists the only legitimate Voids, 51 declared metros with the months BLS left them out. 49 small metros are absent from January 2008 to May 2009, because BLS discontinued 65 small metros with the January 2008 data. Sandusky is absent from January 2008 to December 2024, and Kiryas Joel-Poughkeepsie-Newburgh from January 2015 to December 2024. The ledger holds 1,090 `Missing` Voids. A cell `(1)` is a Void only when the page's note says "Data not available", which is Manhattan, KS for January and February 2010. A `-` cell is a Void, which is Sacramento for May 2017. Footnote C in the flat file is an errata candidate, printed to stderr as `errata candidate: <series> <month>: ...` and never changed in the ledger. Both fetches over the seeded file print 173.

State months come from the first 4 columns of the "Total" group of the seasonally adjusted state table, and metro months from table 3 with its change columns left out. The 51 states and 352 metros start in December 2007. The other 35 metros start in January 2008 (1), January 2010 (3), January 2015 (19), January 2017 (1), January 2019 (1) and January 2025 (10). `python3 -m game eligible --source bls_ces --now 2026-11-27T18:00Z` shows every state and 377 metros as eligible, and the 10 metros that start in 2025 as ineligible.

The ledger comes from Wayback Machine copies, as for LAUS. The seeded flat file is the capture of 2 August 2025, `https://web.archive.org/web/20250802015926id_/https://download.bls.gov/pub/time.series/sm/sm.data.0.Current`, the newest whole one. It is 326,420,655 bytes with sha256 `7c2c63057e422ce549b9b7f1406f5ee7488abd80b95cd35b640d9c10f4295aa0`, and it adds no Print because the backfill already holds each month. To rebuild the ledger, reuse the pages `bls_laus` saved, link them under `data/raw/game/bls_ces/`, and run offline into an empty folder:

```sh
python3 -m game backfill bls_ces --offline --raw data/raw/game --ledger /tmp/ces --now 2026-11-27T18:00Z
python3 -m game fetch bls_ces --offline --raw data/raw/game --ledger /tmp/ces --now 2026-11-27T18:00Z
```

The two runs print `bls_ces: 438 Series, 94618 new Prints` and `bls_ces: 438 Series, 0 new Prints`, and `/tmp/ces` then matches `web/data/game/series/SM*.json` byte for byte. No Print is visible at a Lock before its release: all 94,618 Prints are first seen exactly at their release, by the "For release" line of the page each one cites.

`tests/fixtures/game/raw/bls_ces/` holds both archive indexes, both schedule pages, the state releases for December 2007, July 2013, May 2020, April 2023, December 2025 and January 2026, the metro releases for December 2007, March 2010, June 2017, May 2023 and January 2026, and the 3 newest of each kind. Its flat file keeps only the declared Series' rows for 2025-04, 2025-05 and 2025-06, and its `.meta.json` says so. The directory is `bls_ces`, not `bls`, because the getter names it for the source. `python3 tests/make_bls_ces_fixtures.py` copies them from a seeded `data/raw/game/bls_ces`.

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
