# usaciv fork seams: extension API, pipeline contract, time series, tests

Source read: `/tmp/usaciv-src/usaciv` (MIT, from https://karpathy.ai/usaciv/usaciv-source.zip). Paths below are relative to that root; `file:N` = line N. Everything here comes from reading the code. Nothing was run.

## TL;DR

- **Game UI = one extension folder plus one line.** Create `web/js/ext/predict/index.js` exporting `install(app)` and add `"./predict/index.js"` to `MODULES` in `web/js/ext/index.js:6`. From there use `app.registerMode("predict", {enter, exit, onEscape})`, `app.ui.dock("left"|"right")`, `app.ui.addTopButton`, `app.hash.register("predict", {get,set})`, `app.on(...)`, `app.loadData("forecasts")`, `app.setHighlight`, `app.registerOverlay` and `app.setLens`. The core map needs no changes.
- **The data path is static JSON only.** `app.loadData(name)` fetches `web/data/<name>.json`, and names must match `/^[a-z0-9_-]+$/` (`web/js/main.js:39,1139`). The site has no server, no POST and no storage. Saving Forecasts (and locking them in) needs a backend outside usaciv's model.
- **A new source is one file.** Add a `Source` subclass with `info = SourceInfo(...)`, `fetch()` and `process() -> dict` in `pipeline/sources/<x>.py`; it is auto-discovered (`pipeline/sources/__init__.py:171-190`). **A new web file is one builder module** with `REQUIRES`/`PRODUCES`/`build()` and optionally `check(web_dir)` in `pipeline/build/<x>.py`, also auto-discovered and dependency-ordered (`pipeline/build/__init__.py`). Document its shape in `docs/DATA_CONTRACTS.md`.
- **The pipeline keeps one vintage per source.** Each source's `process()` picks the newest cached release (ACS `_cached_year`, PEP `_cached_vintage`, BEA `year_cols[-1]`). The interim holds one `vintage` string, and `sources.json` cites one vintage per source. **The raw cache never refreshes a file that already exists** (`pipeline/core/fetch.py:116-117`): a series republished at the same URL stays stale unless you pass `--force` or put the release date in `rel_path`. For history (Baselines, resolution), add new *history* sources and files next to the existing ones rather than retrofitting `cities.json`/`nation.json`. `pop_series` in `cities.json` is the one existing per-year series and is a good model to copy.
- **Tests:** run `uv run python -m unittest discover -s tests` (stdlib unittest, README.md:149) and `uv run python -m pipeline check` (validates `web/data`, exits 1 on FAIL). No test covers the JS extension API (`app/api.js`, `ext/`).

---

## 1. Browser extension API (`app`, also `window.__app`)

Assembled in `web/js/main.js:1135-1254` from building blocks in `web/js/app/api.js`. The prose contract is in `docs/DATA_CONTRACTS.md` § "Browser extension API".

### Loading
- `web/js/ext/index.js:6` sets `MODULES = ["./cityView/index.js", "./advisors/index.js", "./layers/index.js"]`. `installExtensions` imports all modules in parallel and installs them in list order (`:8-32`).
- A missing module is logged with `console.info` and skipped. A throwing `install()` is logged and the remaining extensions still install.
- After loading it sets `app.extensions` and emits `"extensions"` (`:29-30`).
- Extensions load **after the first frame** (`main.js:1270`), so the core data is already present.

### Data
| API | Behaviour | Ref |
|---|---|---|
| `app.data.{world,cities,states,nation,lenses,resources,sources}` | Loaded before anything runs; `counties: null` until loaded | main.js:54-57, 1171 |
| `app.loadData(name) → Promise<data\|null>` | Fetches `data/<name>.json` once (cached promise). 404 or invalid JSON resolves to `null`. Sets `app.data[name]` and emits `"data" {name,data}`. Name must match `/^[a-z0-9_-]+$/` | main.js:25-34, 39, 1139-1149 |
| `EAGER_DATA` | `infrastructure, military, wonders, trade` are fetched right after the first frame. Every other file is lazy | main.js:38, 1263-1266 |
| `app.loadCounties()` | `= loadData("counties")` | main.js:1173 |

Pattern (from `ext/layers/index.js:43-46`): `if (app.data[n] !== undefined) use(app.data[n]); else app.loadData(n).then(use)`.

### Modes (one active at a time)
- `app.registerMode(name, {enter(params), exit(), onEscape?()}) → unregister` (`api.js:211-218`).
- `app.setMode(name|null, params)`:
  - exits the current mode, then enters the new one;
  - emits `"mode" {name, prev, params}`;
  - writes the hash on the next task (`api.js:219-246`).
- `app.mode`, `app.modeParams` and `app.hasMode(name)` report the state (`main.js:1250-1251`, `api.js:264-266`).
- Esc runs the active mode's `onEscape()` first. Unless that returns true, the mode is left (`api.js:248-259`).
- Switching between modes is `exit()` followed by `enter()` in one go. The advisors defer teardown in a microtask so the dock survives the switch (`ext/advisors/index.js:290-327`); copy this when a `predict` mode has sub-views.

### UI hosts (`app.ui`, `api.js:272-370`)
- `dock(side="left"|"right", {width=380, label}) → <aside>`:
  - one dock per side; calling `dock()` again returns the same element;
  - becomes a bottom sheet on phones (≤700px);
  - shrinks the usable map area, so `flyTo`/`fitBounds`/`visibleArea` adjust;
  - the element starts empty and you fill it. Advisors use left at 460px; the City view uses right.
- `undock(side)` hides the dock and **empties it**. `dockWidth(side)` and `isDockOpen(side)` report its state.
- `addTopButton({id, icon, label, onClick, title})` adds a button before Share/Help/Almanac. Reusing an `id` replaces the button. `icon` is an `icons.js` id or an emoji (`api.js:340-358`).
- `toast(msg)`.
- Map toggles (`api.js:374-544`):
  - `addMapToggle({id,label,icon,get,set,title,default}) → remove` adds a switch to the "Map" menu;
  - the switch state is persisted in the hash key `layers=`;
  - `setMapToggle(id,on)` and `mapToggles()` drive and list the switches.
- Panels: `app.panels.{city,state,close,element}` (`main.js:1242`).

### URL hash
- `app.hash.register(key, {get()→string|null, set(value|null)}) → unregister`. The keys `lens, city, state, at` are reserved and throw (`api.js:54, 159-179`).
- A key registered after load gets `set(v)` in a microtask if it is already in the URL.
- Hash changes push a history entry; camera moves replace the current one. Writes are debounced by 350ms (`api.js:55`).
- `app.hash.update()` is debounced, `soon()` writes on the next task, `flush()` writes now, and `value(key)` reads the current hash (`main.js:1239`).
- Existing extension keys: `advisor` (`ext/advisors/index.js:330`), `view` (`ext/cityView/index.js:423`) and `layers`. A `predict=<releaseId>` key would fit the same pattern.

### Events (`app.on(name, fn) → off`, `app.emit`)
Handlers run in registration order. The first handler that returns `true` consumes the event (`api.js:18-50`).

| Event | Payload | Emitted at |
|---|---|---|
| `resize` | `{w,h,dpr,docks?}` | main.js:359, 690 |
| `lens` | lens object | main.js:516 |
| `select` | `{kind:"city",city}` / state / null | main.js:588 |
| `hover` | `{cell,city,resource,x,y,layer,item}` | main.js:896 |
| `camera` | `{x,y,scale,Rpx,moving}` | main.js:905 |
| `mapclick` | `{cell,city,resource,state,x,y,pointerType,layer,item}`; return true to consume | main.js:1035 |
| `escape` | `{}`; return true to consume | main.js:1096 |
| `data` | `{name,data}` | main.js:1144 |
| `mode` | `{name,prev,params}` | api.js:241 |
| `extensions` | list of installed specs | ext/index.js:30 |

Click order: outside a mode, a static layer's `click` runs first, then `mapclick`. Inside a mode, `mapclick` runs first (DATA_CONTRACTS.md § Hover and click).

### Map drawing for a game
- **Highlight:** `app.setHighlight({cells?:Set, cities?:Set<cbsaId>, states?:Set<idx>, resources?, dimOthers?, color?})`.
  - Use it to pick out "the cities in this round". `app.highlightBounds()` plus `app.fitBounds()` frame them (`main.js:1201-1202`, `web/js/render/overlays.js:1-11`).
  - Replace the highlight object after mutating it, or call `app.invalidate()`.
- **Overlays:** per-frame drawing. `app.registerOverlay({id, z, space:"world"|"screen", draw(ctx,cam,app), hidden?, snapshot?}) → off` (`main.js:1178-1191`; transform set in `render/overlays.js:135-153`).
  - `z<100` draws under the banners and `z≥100` above them (main.js:241, 247).
  - `snapshot:true` with `z<100` includes the overlay in share images (main.js:731). This is useful for result cards.
- **Static layers:** cached art (`registerStaticLayer`, documented in DATA_CONTRACTS.md). The cache is keyed on `sig()` and `visible()`. Nothing may animate.
- **Lens:** `app.setLens(lensObject)` accepts a lens object, not only an id (`main.js:1216-1221`). A game could build a "your forecast error" choropleth as an ad-hoc lens object (shape: DATA_CONTRACTS.md § lenses.json, `values` per cell). [INFERENCE: not exercised. The advisors do set lenses while in a mode, see main.js:1219 comment.]
- **Camera and selection:** `flyTo`, `fitBounds`, `home`, `visibleArea`, `selectCity(idOrCity)`, `selectState(ref)`, `clearSelection`, `cellAt`, `hitCity` (`main.js:1207-1232`).
- **Model to copy:** `ext/advisors/index.js`. It shows a top button (`:71`), a mode (`:290`), a dock (`:83`), a hash key (`:330`), a `mapclick` hook (`:280`) and lazy-loaded views (`ADVISORS[].load`). `ext/cityView` shows `loadData` plus the `"data"` event (`:467-470`) and highlight use (`:154`, `:354`).

### Skeleton for `ext/predict/index.js` (built only from the calls above)
```js
export function install(app) {
  const btn = app.ui.addTopButton({ id: "btn-predict", icon: "🎯", label: "Predict",
    onClick: () => app.setMode(app.mode === "predict" ? null : "predict", {}) });
  let current = null;
  app.registerMode("predict", {
    enter(p) { current = p.id || null; const el = app.ui.dock("left", { width: 420, label: "Predict" });
               app.loadData("releases").then((d) => render(el, d, current)); },
    exit() { app.ui.undock("left"); app.setHighlight(null); current = null; },
  });
  app.hash.register("predict", { get: () => (app.mode === "predict" ? current || "open" : null),
    set: (v) => (v ? app.setMode("predict", { id: v === "open" ? null : v }) : app.mode === "predict" && app.setMode(null)) });
  app.on("mode", ({ name }) => btn?.setAttribute("aria-pressed", String(name === "predict")));
}
```

## 2. Pipeline source and build contract

CLI: `uv run python -m pipeline fetch|process|build|check|all|list|serve|package [names] [--force] [--deps] [--offline]` (`pipeline/__main__.py:1-21, 169-200`).

### Stages
1. **fetch.** `Source.fetch(force)` calls `self.download(url, rel_path)` and writes to `data/raw/<id>/<rel_path>`. Each download also records `{url, sha256, bytes, retrieved}` in `data/raw/<id>/manifest.json` (`pipeline/core/fetch.py:108-148`).
   - Retries: 3 attempts with exponential backoff (`fetch.py:36-37`).
   - `expect_binary=True` rejects an HTML response.
   - `download_prefix` keeps only the header plus one block of a large sorted text file.
   - `discard(rel)` forgets a bad file.
   - **The cache is keyed only on `rel_path`.** An existing file is returned untouched unless `force` (`fetch.py:116-117`).
   - Under `--offline`, a missing file raises `OfflineError` (`fetch.py:118-119`), and sources must skip their "is there a newer release?" discovery (see `pep.py:66-72`).
2. **process.** `Source.process() → dict`. It may contain `"vintage"` (str) and `"_files"` (the raw files used). `cmd_process` pops `vintage` and calls `save_interim(id, data, vintage=...)`, which writes `data/interim/<id>.json` as `{name, processed, vintage, data, files?}` (`pipeline/__main__.py:68-75`, `pipeline/core/store.py:30-42`).
   - Read it back with `load_interim(name)` (the `data` part) or `load_interim_payload(name)` (the whole payload).
   - Sources know nothing about hexes, cities or the UI (`pipeline/core/source.py:1-11`).
3. **build.** A builder module needs:
   - `REQUIRES` (source ids, `_interim` names or `x.json` names);
   - `PRODUCES` (`_name` interims and/or web file names);
   - `build()`.

   `RUN_LAST` is optional (`pipeline/build/__init__.py:1-11`). Builders are topologically ordered (`:29-49`). A builder is skipped when it is up to date: outputs newer than its inputs and its own code, including relatively imported helper modules (`pipeline/__main__.py:107-131`). Write output with `store.write_web("x.json", obj)`, which is atomic and uses `allow_nan=False` (`store.py:56-59`).
4. **catalog** (`RUN_LAST`) writes `sources.json` from every source's `SourceInfo`, its interim `vintage` and the manifest entries listed in `files` (`pipeline/build/catalog.py:20-35`). The in-app Almanac reads it, so a new source is cited automatically.
5. **check.** `pipeline/check.py` validates `REQUIRED = world, cities, states, nation, lenses, sources` and `OPTIONAL = resources, counties` (`check.py:39-40`). It then discovers every `check(web_dir)` defined in `pipeline/build/*` (`check.py:916-957`). Lines are `(PASS|NOTE|WARN|FAIL, msg)`. A missing output must be a NOTE, and a check that raises counts as a FAIL (DATA_CONTRACTS.md § Pipeline conventions).
6. **package.** Builds `usaciv.zip` (the site, minus `web/dev`) and `usaciv-source.zip`. The site must contain `data/cities.json`, `data/world.json` and `index.html` (`pipeline/package.py:116-146`).

### Rules from DATA_CONTRACTS.md
- Python is stdlib only (`pyproject.toml`: `dependencies = []`).
- `null` means no data; never write `0` for unknown.
- Money is in USD and shares are 0..1.
- Optional files carry `"version":1`, `"vintage"` and `"sources":[ids]`. Eager files must stay under ~300 kB.
- Identifiers:
  - cities are keyed by 5-digit CBSA id (`cities.json` `id`);
  - counties by 5-digit GEOID, in world.json `counties` order (`counties.json` is column-oriented);
  - states by postal abbreviation or FIPS.

### Steps: add a time-series source and a `web/data/<name>.json`
1. Create `pipeline/sources/<x>.py` with `class X(Source): info = SourceInfo(id=..., title, publisher, homepage, license, description, used_for=[...])`.
   - `fetch(self, force=False)`: discover the release unless `self.offline`, then `self.download(url, "<release-date>/<file>")`. **Put the release identifier in `rel_path`** so a revised publication lands in a new file instead of hitting the stale cache. Check the first bytes and `discard` on a mismatch (pattern: `pep.py:73-79`).
   - `process(self)`: return `{"vintage": "...", "_files": [...], ...}`.
2. Create `pipeline/build/<y>.py` with `REQUIRES=["<x>", ...]`, `PRODUCES=["<y>.json"]`, `build()` calling `write_web`, and `check(web_dir)` (template: `pipeline/build/disasters.py:74-160`, with `version`/`vintage`/`sources` keys at `:129-132` and its check at `:153`).
3. Add a `### <y>.json (lazy)` section to `docs/DATA_CONTRACTS.md`. Add the name to `EAGER_DATA` (`main.js:38`) only if the file is small and needed on first frame. Otherwise the extension calls `app.loadData("<y>")`.
4. Add a `tests/test_<y>.py` (pure functions plus `check()` on a tiny temp dir, like `tests/test_trade.py` and `tests/test_districts.py`).
5. Run `uv run python -m pipeline fetch <x> && uv run python -m pipeline process <x> && uv run python -m pipeline build --deps <y> && uv run python -m pipeline check` (README.md:155-162).

## 3. Carrying a history of past values: what assumes one vintage

**Single-vintage assumptions:**
- **Sources pick the newest release and drop the rest.**
  - ACS: `latest_year`/`_cached_year` keep the newest year that has every table, and `process` emits one `year`/`vintage` (`pipeline/sources/acs.py:43-68, 96-103`).
  - PEP: `_cached_vintage` keeps the newest vintage, but that vintage holds **every year 2020…latest** in a `pop` list aligned with `years` (`pipeline/sources/pep.py:57-64, 86-120`).
  - BEA CAGDP2: the file holds several year columns, but `process` keeps only `year_cols[-1]` (`pipeline/sources/bea_gdp.py:48-50`).
- **Raw files stay cached by year folder** (`data/raw/acs_1yr/<year>/...`), so older releases remain on disk once fetched, but nothing reads them. [INFERENCE from `acs.py:40-41,62-68`.]
- **Interim and catalog:** `save_interim` stores one `vintage` string per source (`store.py:30-42`), and `sources.json` gives each source one `vintage` (`catalog.py:33-34`, contract at DATA_CONTRACTS.md § sources.json).
- **`nation.json`:** `{vintage, year, gdp_vintage, ...}`, a single ACS year (`pipeline/build/cities.py:329-333`). `check_nation` requires `year` to be an int (`check.py:457-465`). The top bar renders it (`main.js:1256`, `renderTopbar(nation)`).
- **`growth.py`:** `growth = pop(end)/pop(BASELINE_YEAR=2021) - 1`, where `end` is nation.json `year`, capped by `MAX_GROWTH=0.25` (`pipeline/build/growth.py:1-47`). `check_growth` enforces **one window everywhere, ending at nation.json `year`** (`check.py:267-293`).
- **`yields.py`:** `gdp_profile(lines, year)` returns `{total, year, by_industry, ...}` for one year, and cities and states expose `gdp_year` (`pipeline/build/yields.py:138-164, 252-260`). `cities.py:205, 239, 324` and `states.py:158, 171` pass in that single ACS/BEA year.
- **`cities.json`, `states.json`, `counties.json`, `lenses.json`:** each value is a scalar for the current vintage, and each file has one `vintage` (`counties.py:210`; DATA_CONTRACTS.md §§ cities, counties, lenses). Lens `domain` is a percentile range of the current values.
- **Existing series:** `cities.json` `pop_series` `{year: pop}` comes from the one PEP vintage (`cities.py:150-155, 262`; contract at DATA_CONTRACTS.md:99, 113; checked at `check.py:362`). It is the only per-year series published today.

**What history requires (recommended shape):**
1. **Add, don't retrofit.** Keep `cities.json`, `nation.json` and the lenses on "latest". Retrofitting would break `check_growth`, `check_nation` and every advisor or City View reader of those fields (DATA_CONTRACTS.md § "Who reads which fields").
2. **One history source per resolving series.** It fetches every release (or the full back-series file, as PEP and BEA already ship) into release-dated `rel_path`s, so each published value stays reproducible with its sha256. Its `process()` emits `{series: {geoId: [[period, value, releaseDate], ...]}}`.
   - The `vintage` string becomes a summary such as "releases 2019–2026".
   - `_files` lists every release file, so the Almanac cites them all.
3. **Revisions are a new axis.** A history of *first-print* values (what resolves a Forecast) differs from the latest-revised series. The interim needs `(period, release_date)` pairs, not just `period`.
   - The fetch cache never refreshes a path (`fetch.py:116-117`), so first prints are preserved naturally if each release lands under its own path. This only works if the publisher keeps past release files addressable. Whether each agency does is unverified here (see the release-catalog ticket).
4. **A builder for `<series>_history.json`.**
   - Keys: CBSA id, county GEOID or state FIPS, matching the map.
   - Must be lazy: county × years × series will exceed the ~300 kB eager budget.
   - Needs its own `check()`.
   - Geography changes (OMB delineation updates, CT planning regions) need the same member-county guard that `growth.py` and `pop_series` apply (`growth.py:12-18`, `cities.py:153`). Otherwise a CBSA's history mixes county sets.
5. **Baselines:** computed in a builder from the history (e.g. last value, trend), or client-side. That decision belongs to the scoring ticket; either approach fits the builder or `loadData` seams above.

## 4. Tests guarding the contracts

Run:
- `uv run python -m unittest discover -s tests` (README.md:149; stdlib unittest, Python ≥3.11 per `pyproject.toml`);
- `uv run python -m pipeline check`, which exits 1 on any FAIL (README.md:145, `__main__.py:185-192`).

| Test | Guards |
|---|---|
| `tests/test_builders.py` | builder discovery, dependency order, `--deps` selection, staleness skipping |
| `tests/test_builder_checks.py` | `check(web_dir)` discovery and levels; a raising check is a FAIL; real builder checks must not fail on a dataset without their files (`:79`) |
| `tests/test_check.py` | `pipeline.check` on a tiny synthetic v2 dataset (core file shapes) |
| `tests/test_store.py` | atomic writes, the `_files` convention |
| `tests/test_fetch.py` | retries, atomic files, HTML guard, `url_exists`, offline (local HTTP server) |
| `tests/test_growth.py` | growth window, PEP source, sources' `--offline` fetch |
| `tests/test_city_view.py` | footprints, ranks, peers, **pop series**, resource summaries |
| `tests/test_hexgrid.py` + `tests/fixtures/hex_cases.json` | hex math shared with `web/js/hex.js` (regenerate with `tests/make_hex_fixture.py`) |
| `test_citizens`, `test_districts`, `test_county_lenses`, `test_infrastructure`, `test_military`, `test_trade`, `test_wonders`, `test_gdp_fill` | each builder's helpers and its `check()` |

**Gap:** nothing tests `web/js/app/api.js`, `web/js/ext/*` or `main.js`. The only JS test is `web/dev/trailer/mp4.test.js`, which is unrelated. A `predict` extension would need its own JS test harness or manual verification.

## Sources (all files under `/tmp/usaciv-src/usaciv`)
- `web/js/main.js` (lines 25-39, 54-72, 240-247, 359-905 event emits, 1135-1270)
- `web/js/app/api.js` (1-544)
- `web/js/ext/index.js` (1-32)
- `web/js/ext/advisors/index.js` (1-60, 71-119, 280-337)
- `web/js/ext/cityView/index.js` (102-159, 285-470)
- `web/js/ext/layers/index.js` (1-50)
- `web/js/render/overlays.js` (1-16, 135-153)
- `web/js/app/urlstate.js` (1-17)
- `pipeline/core/source.py`
- `pipeline/core/fetch.py`
- `pipeline/core/store.py`
- `pipeline/core/paths.py`
- `pipeline/sources/__init__.py`
- `pipeline/sources/pep.py`
- `pipeline/sources/acs.py`
- `pipeline/sources/bea_gdp.py`
- `pipeline/build/__init__.py`
- `pipeline/build/growth.py`
- `pipeline/build/cities.py`
- `pipeline/build/states.py`
- `pipeline/build/yields.py`
- `pipeline/build/counties.py`
- `pipeline/build/catalog.py`
- `pipeline/build/disasters.py`
- `pipeline/__main__.py`
- `pipeline/check.py`
- `pipeline/package.py`
- `docs/DATA_CONTRACTS.md`
- `README.md` (105, 140-162)
- `pyproject.toml`
- `tests/*.py`
- Upstream archive: https://karpathy.ai/usaciv/usaciv-source.zip
