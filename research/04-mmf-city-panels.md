# mmf geography: can it draw a Panel per listed city?

Researched 2026-11-26 for [#12](https://github.com/fnefh/us-game/issues/12) (map [#1](https://github.com/fnefh/us-game/issues/1)). "Computed" means I ran the numbers myself on the files named, with the method shown. **[INFERENCE]** marks my judgment rather than a sourced fact. mmf code is cited at `fnefh/mymirofish` `origin/main` = [`65c651c`](https://github.com/fnefh/mymirofish/tree/65c651c6bb5adbca6c1801c51bc78fef16601bb4).

## Verdict

**No, not for the listed cities.** mmf cannot draw a Panel below the state today. The CES 2024 file it samples does carry county FIPS, ZIP and congressional district, so the code change is small. But the data is far too thin. The median listed metro has **46 CES 2024 respondents** and the median county has **5**. 439 counties have none. A Panel that stays under mmf's 25% warning can hold about a quarter of those rows: **11 Personas for the median metro, 1 for the median county**. Only **11 of the 387 metros** can carry a 200-Persona Panel without the warning, and **none** can reach the 2,000 cap. Pooling the keyless CES cumulative file (2006–2025, 718,955 rows) lifts the median metro to **547 rows**. That is enough for a small Panel in about every metro, but not per county, and the respondents span 20 years. ACS PUMS has the rows but no party or lean, and its smallest geography is the PUMA, not the county. **[INFERENCE]** Even with enough rows, a city Panel would add almost nothing for forecasting the next Print. Its attributes are a one-time cross-section driven by party, not a monthly local signal. A quick check on the 50 largest metros found no link between CES answers and the next month's change in unemployment.

## 1. What mmf does today (verified in source)

| Fact | Where |
|---|---|
| Panel cap is 2,000 Personas (`MAX_PANEL = 2_000`); `mmf panel draw --size` must be 1–2,000. | [`inputs.py` L14](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/inputs.py#L14) |
| The warning fires when `size > 0.25 * sample.rows` (`OVERSIZE = 0.25`). `sample.rows` is the **raw** count of rows with weight > 0 that pass the filters (`rows=len(frame)`), not a weighted count. Text: "above about 25%, the Panel stands for this survey sample more than for the population". | [`microdata.py` L30](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/panels/microdata.py#L30), [L175](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/panels/microdata.py#L175), [L207](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/panels/microdata.py#L207), [L213–214](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/panels/microdata.py#L213-L214), [`cli.py` L1468–1472](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/cli.py#L1468-L1472) |
| Personas are drawn by systematic PPS on `commonweight`. A draw larger than the matching rows is refused. | [`microdata.py` L172–182](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/panels/microdata.py#L172-L182) |
| `ces2024`: `region=Region("inputstate")`. It also records `pid7` party, race, religion, marital status, `employ` and citizenship. | [`datasets.py` L678–724](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/panels/datasets.py#L678-L724) |
| `trim` writes only `data.columns` to the cache, so `countyfips`, `lookupzip` and `cdid119` are dropped at fetch time. | [`datasets.py` L145–157, L904–940](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/panels/datasets.py#L904-L940) |
| `region` is filterable, and a filter matches the label from `regions.tsv` (state names for `ces2024`). | [`microdata.py` L25, L306–312](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/panels/microdata.py#L306-L312) |
| Size references: a Poll asks 30 Voices by default (`VOICES = 30`). The README example draws `--size 200`. | [`poll.py`](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/poll.py), [README](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/README.md) |

So a warning-free Panel of N Personas needs at least 4N matching rows: **120 rows for 30 Personas, 800 for 200, 8,000 for 2,000.**

A city Panel would need mmf to (a) add `countyfips` to the `ces2024` columns (or a second region-like attribute), (b) ship a county → CBSA table and labels, and (c) let `filters: region:` take a county or metro. **[INFERENCE]** That is a small change. The rows are the blocker, not the code.

## 2. CES 2024 geography fields and counts per listed area

**Source file.** `/Users/protoneutron/mmf-data/ces2024/ces2024_raw.csv` is the **full** Common Content file, not mmf's trimmed cache. It is `CCES24_Common_OUTPUT_vv_topost_final.csv` from [doi:10.7910/DVN/X11EP6](https://doi.org/10.7910/DVN/X11EP6) (fetched keyless from Dataverse; the saved response headers show this), with 60,000 rows and 694 columns.

**Geography fields present (computed):**

| Field | Filled | Distinct | Notes |
|---|---|---|---|
| `inputstate` | 60,000 | 51 | What mmf uses today |
| `lookupzip` | 60,000 | 15,764 | ZIP used to look up the other geographies |
| `inputzip` | 21,821 | 10,099 | Asked only when the address was not confirmed |
| `countyfips`, `countyname` | 59,999 | 2,727 | The cumulative-file guide says county is "Imputed from input zipcode" ([guide v12](https://dataverse.harvard.edu/api/access/datafile/14076560)). Connecticut uses the **old 8 counties**, not the 9 planning regions BLS and Census now publish. |
| `cdid118`, `cdid119` | 60,000 | 52 | District number within the state |
| `regzip` (+ `_post` versions) | partial | — | Registration ZIP |

**Weights are calibrated to states, not metros.** The weights are entropy-balanced to the 2023 ACS on age, gender, race, Hispanic origin and education. For the Common Content they are then "post-stratified across states and statewide political races", trimmed at 15 and normalized to the sample size ([CES 2024 guide](https://dataverse.harvard.edu/api/access/datafile/12050326), pp. 16–17). Nothing calibrates them within a metro or county, so a metro subset is only weighted to its state's margins **[INFERENCE from the documented weighting]**.

**Method (computed).** Each CES row's `countyfips` (zero-padded to 5 digits) was joined to the [OMB July 2023 delineation file](https://www2.census.gov/programs-surveys/metro-micro/geographies/reference-files/2023/delineation-files/list1_2023.xlsx) (387 metropolitan statistical areas, 37 metro divisions and 538 micro areas, excluding Puerto Rico). This matches the release catalog's "387 MSAs, 37 metro divisions". Connecticut's old counties were mapped with the [2020 delineation](https://www2.census.gov/programs-surveys/metro-micro/geographies/reference-files/2020/delineation-files/list1_2020.xls) (CBSA codes 14860, 25540, 35300 and 35980 carry over). The new Waterbury-Shelton, CT metro (47930) cannot be separated, so it shows 0. The county universe is the [2024 Gazetteer](https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_counties_national.zip): 3,144 counties, 3,135 outside Connecticut. For each area I computed raw rows, weighted rows (sum of `commonweight`; it sums to 60,000 nationally) and the Kish effective sample size n_eff = (Σw)²/Σw².

**Metros (387 listed MSAs):**

| Case | Area | Raw rows | Weighted | n_eff | Largest Panel without warning (rows/4) |
|---|---|---|---|---|---|
| Largest | New York-Newark-Jersey City | 3,105 | 2,990 | 889 | 776 |
| Typical (median = 46) | Columbia, MO | 45 | 46.9 | 15.3 | 11 |
| Small (10th percentile = 19) | Decatur, IL | 19 | 23.5 | 11.3 | 4 |
| Smallest with any rows | Columbus, IN | 7 | 4.0 | 3.9 | 1 |
| None | Eagle Pass, TX (and Waterbury-Shelton, CT, see above) | 0 | 0 | 0 | — |

Distribution: quartiles 28 / 46 / 114 rows, 90th percentile 299. Metros with ≥ 120 rows (a 30-Persona Panel): **94**. With ≥ 800 (200 Personas): **11**. With ≥ 8,000 (2,000 Personas): **0**. Metro divisions: median 351 rows, smallest San Rafael, CA with 19.

For the release catalog's 10 EIA gasoline cities, approximated by their CBSAs **[INFERENCE: EIA's city areas need not match CBSAs]**, raw rows are: New York 3,105 · Chicago 1,731 · Los Angeles 1,562 · Houston 1,106 · Miami 937 · Boston 760 · Seattle 664 · Denver 575 · San Francisco 548 · Cleveland 489. All ten clear 120 rows. None clears 4,000, so even here a Panel tops out between 122 and 776 Personas without the warning.

**Counties (3,135 outside Connecticut):**

| Case | County | Raw rows | Weighted | n_eff |
|---|---|---|---|---|
| Largest | Los Angeles County, CA | 1,212 | 1,358 | 363 |
| Typical (median = 5) | Jackson County, IA | 5 | 3.0 | 4.2 |
| Smallest with any rows (1 row; many counties) | e.g. Crowley County, CO | 1 | 0.17 | 1 |
| Smallest listed | Loving County, TX (also King TX, McPherson NE, Kalawao HI) | 0 | 0 | 0 |

439 counties have **0** rows. 440 have ≥ 30, **107** have ≥ 120, and only **3** have ≥ 800 (Los Angeles, Cook, Maricopa). 3,285 rows (5.5%) live in counties outside any CBSA, and the 538 micro areas hold a median of 8 rows each, which matters for permit Series by CBSA.

**Is that enough for a Panel?** Not for the game's list. A Panel of the median metro would be about 11 Personas before the warning, and 46 even if every row were taken (then the Panel *is* the sample). The effective size is a third of that again (n_eff ≈ 15). For comparison, mmf's state Panels today range from 95 rows (Wyoming) to 4,900 rows (computed with the same method on `inputstate`).

## 3. Other keyless sources with metro or county geography

| Source | Keyless access (checked 2026-11-26) | Finest geography | Rows reaching listed areas (computed) | Lacks |
|---|---|---|---|---|
| **CES Cumulative Common Content 2006–2025** ([doi:10.7910/DVN/II2DB6](https://doi.org/10.7910/DVN/II2DB6), V12) | All 4 files open on Dataverse; `cumulative_2006-2025.feather` downloaded with no key | `county_fips` (imputed from ZIP), ZIP, district | 718,955 rows. **2020–2025 pooled (248,200 rows):** median metro 188 rows; 281 metros ≥ 120, 53 ≥ 800, 1 ≥ 8,000; median county 18, 167 counties with 0. **2006–2025:** median metro 547; 383 ≥ 120, 147 ≥ 800, 16 ≥ 8,000; median county 53, 63 counties with 0. | Nothing on lean or party (has `pid3`, `ideo5`, vote), but respondents span up to 20 years. `weight_cumulative` only rescales each year ([guide](https://dataverse.harvard.edu/api/access/datafile/14076560) p. 12). mmf reads only `ces2024`'s column names. |
| **ACS PUMS** 1-year / 5-year ([2024 1-Year files](https://www2.census.gov/programs-surveys/acs/data/pums/2024/1-Year/)) | Bulk CSV zips on `www2.census.gov` are keyless. The **Census Data API now redirects to `missing_key.html`** for PUMS queries (observed 302), so it needs a key. | PUMA: "no fewer than 100,000 people each" ([Census](https://www.census.gov/programs-surveys/geography/guidance/geo-areas/pumas.html)). No county or CBSA field. | About 1% of adults a year (Montana: 9,268 adult rows). Using the [2020 tract-to-PUMA file](https://www2.census.gov/geo/docs/maps-data/data/rel2020/2020_Census_Tract_to_2020_PUMA.txt) (2,463 PUMAs): only **437 of 3,144 counties** and **141 of 386 mappable metros** are an exact union of PUMAs. In 70 metros no PUMA lies wholly inside. Examples, adults in 2024 1-year PUMS: Columbia, MO 959 rows in PUMAs wholly inside (4,261 in PUMAs touching it); Billings, MT 579 (3,865); Enid, OK **0** (1,092 in its 4-county PUMA). | **No party, ideology, vote or any attitude.** mmf's `lean` would have to be imputed (mmf imputes only openness and temperament today). It has employment status (ESR), occupation, industry, income and commuting. |
| **CPS Basic Monthly** ([Census page](https://www.census.gov/data/datasets/time-series/demo/cps/cps-basic.2026.html), CSV, keyless) | Yes (Oct 2026 file downloaded) | `GTCBSA` and `GTCO` for areas the disclosure rules allow ([geography attachment](https://www2.census.gov/programs-surveys/cps/datasets/2026/basic/2025%20Geography%20Cover.pdf)) | Oct 2026: 72,298 adult civilian rows. **278 CBSAs** identified, median **77 adults a month**. **112 listed metros are not identified at all.** 305 counties identified. | No party, ideology or vote (a November supplement covers turnout only). But it is the household survey behind LAUS, so labor-force status is real and monthly. The attachment warns that small areas "will fluctuate wildly" May 2025–Jul 2026 during the sample phase-in. |
| GSS ([mmf `gss2024`](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/panels/datasets.py#L794)) | Public file | 4 Census regions (finer geography is restricted) | — | — |

**What would make city Panels possible** **[INFERENCE, ranked by effort]:**
1. **Large metros only, CES 2024 as is:** add `countyfips` plus a county → CBSA table to `ces2024`. This covers 94 metros at 30 Personas, 11 at 200, and all 10 EIA cities at ≥ 122.
2. **Most metros:** a new `ces-cumulative` dataset filtered to recent years. 2020–2025 gives 281 metros at 30 Personas. All years gives 383 metros at 30 and 147 at 200, at the cost of mixing 2006 and 2025 respondents and their pre-2024 county codes.
3. **Every county:** no keyless survey with party or lean reaches it. Covering it needs a synthetic population: ACS PUMS or ACS county tables for demographics, with lean modelled from CES (e.g. multilevel regression and post-stratification, or statistical matching). That is a new data-fusion step in mmf, and the county margins it produces are modelled, not observed.

## 4. Would a city Panel carry signal for the next Print?

**[INFERENCE] Very little beyond the Series history.** The reasons:

- **The attributes are static.** A Panel samples one survey wave (the CES 2024 pre-election wave ran Oct 1–Nov 4, 2024, per the cumulative guide's field-date table). Its ages, education, income bands, lean and party do not change between monthly Releases, so they cannot explain a month-to-month change. Everything that moves the next Print comes from inputs the Personas never see.
- **What actually drives the Prints.** Substate LAUS estimates are built by the Handbook method from CES payrolls, QCEW, residence-adjusted ACS commuting ratios, UI claims counts and population shares, then scaled to the state model ([BLS Handbook of Methods, LAUS calculation](https://www.bls.gov/opub/hom/lau/calculation.htm)). The useful signals for the next metro or county unemployment Print are therefore the state Print (out two weeks earlier, per the release catalog), weekly state UI claims and the CES payroll series. An LLM agent can read all of these directly. Gas prices and permits have similar non-survey drivers (crude and wholesale prices; builder applications).
- **Survey opinion is mostly party.** Mian, Sufi & Khoshkhou find that economic expectations swing with the party that holds the White House while household spending in administrative data does not move ([REStat 2023](https://ideas.repec.org/a/tpr/restat/v105y2023i3p493-510.html)). In CES 2024 the 50 largest metros' weighted share saying the national economy "got worse" (`CC24_301` = 4–5) correlates **r = 0.72** with their Republican share (`pid3` = 2) (computed).
- **Perceptions follow local conditions; they do not lead them.** Ansolabehere, Meredith & Snowberg show that people's sense of unemployment tracks the conditions of people like them, and that state unemployment correlates with national economic evaluations ([Economics & Politics 2014](https://eriksnowberg.com/papers/Ansolabehere%20Meredith%20Snowberg%20Mecroecoromic%20Voting5.pdf)). Kudlyak & Miskanic find the Conference Board's "jobs plentiful" share correlated −0.85 with the national unemployment rate in 1977–2019, and useful because it is **monthly and arrives before** the official rate ([FRBSF Economic Letter 2024-25](https://www.frbsf.org/research-and-insights/publications/economic-letter/2024/09/how-aware-is-public-of-labor-market-conditions)). That kind of value needs a fresh national survey every month, which a fixed CES 2024 Panel cannot provide.
- **The "employment" attribute is not the BLS concept.** Weighted CES 2024 respondents who call themselves "Unemployed" (`employ` = 4) are **15.6%** of those in the labor force (`employ` 1–4); adding "temporarily laid off" gives 17.3% (computed). The official U.S. rate for October 2024 was 4.1% (BLS series `LNS14000000`, [API v1](https://api.bls.gov/publicAPI/v1/timeseries/data/LNS14000000)). The CES item has no job-search test and comes from an opt-in panel, so a Persona's "unemployed" label says little about the local rate.

**Check on the 50 largest metros (computed, illustrative only).** Sample: metros with ≥ 200 CES 2024 rows (n = 50, 207–3,105 rows each). CES weighted shares were compared with LAUS not-seasonally-adjusted metro unemployment rates (`LAUMT…03`) from [`la.data.60.Metro`](https://download.bls.gov/pub/time.series/la/). These are current, revised values, not first prints. BLS returned 403 for a User-Agent without a plain email phrase and 200 for `Research script; email …`.

| Pair | r | p |
|---|---|---|
| CES "unemployed" share vs LAUS level (avg Sep–Oct 2024) | 0.27 | 0.05 |
| CES "economy worse" vs Republican share | 0.72 | < 0.001 |
| **Next-Print proxy:** Δ(year-over-year rate) Oct→Nov 2024 vs CES "economy worse", controlling for Oct year-over-year change | 0.14 | 0.33 |
| Same, vs CES "unemployed" share | −0.03 | 0.85 |
| 12-month-ahead change (Sep 2024→Sep 2025) vs "economy worse", controlling for the prior 12-month change and the level | −0.34 | 0.02 |
| Same, vs "unemployed" share | 0.11 | 0.45 |

At the game's horizon, the next monthly Print, nothing shows up. The one nominal hit is at 12 months, has the counterintuitive sign (metros gloomier in 2024 saw *smaller* rises), rests on 50 points and one cross-section, and fails a Bonferroni correction across the four forecast tests (0.02 × 4 = 0.08). Treat it as noise **[INFERENCE]**. This check covers only the 50 best-sampled metros. Smaller areas would be noisier still: the median metro's n_eff of about 15 gives a standard error of about ±13 points on a 50% share.

**Judgment [INFERENCE].** A city Panel could voice *who lives there*. That could be colour for a Simulation, or a check that an agent's story fits the place. It is not a forecasting input: at best it repeats slow-moving facts that ACS tables already give exactly, and at worst it injects partisan mood. Do not plan the game around mmf city Panels as Players with local edge. If mmf joins the League, a state- or nation-level Panel predicting from the same Series history and catalog data as every other Player is the honest setup.

## Reproduction

Everything was run in Python (pandas) on 2026-11-26:
- CES: `ces2024_raw.csv` columns `caseid, commonweight, inputstate, lookupzip, inputzip, countyfips, cdid119, employ, CC24_301, pid3`. Weighted counts are Σ`commonweight`; n_eff = (Σw)²/Σw².
- Crosswalks: `list1_2023.xlsx` (header row 3; CBSA rows with a county FIPS; excluding state 72). Connecticut from `list1_2020.xls`. Counties from `2024_Gaz_counties_national.txt`.
- Cumulative CES: `cumulative_2006-2025.feather` (Dataverse file 14076522) columns `year, county_fips`, joined to the same crosswalk.
- PUMS: `csv_p{mo,ok,mt}.zip` (2024 1-year), adults = `AGEP ≥ 18`. PUMA ↔ county from the 2020 tract-to-PUMA file. "Exact union" means every PUMA touching the area lies wholly inside it.
- CPS: `oct26pub.csv`, adults = `PRTAGE ≥ 18` and `PRPERTYP = 2`, identified means `GTCBSA > 0` / `GTCO > 0`.
- LAUS: `la.data.60.Metro`, series `LAUMT{st}{cbsa}00000003`, CBSA = characters 8–12. Partial correlations use residuals from OLS on the listed controls.

## Sources

- mmf source (`origin/main` 65c651c): [`inputs.py`](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/inputs.py) · [`panels/microdata.py`](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/panels/microdata.py) · [`panels/datasets.py`](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/panels/datasets.py) · [`cli.py`](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/cli.py) · [`poll.py`](https://github.com/fnefh/mymirofish/blob/65c651c6bb5adbca6c1801c51bc78fef16601bb4/src/mmf/poll.py)
- Listed geographies: `research/01-release-catalog.md` on branch [`research/01-release-catalog`](https://github.com/fnefh/us-game/blob/research/01-release-catalog/research/01-release-catalog.md)
- CES 2024 Common Content: [doi:10.7910/DVN/X11EP6](https://doi.org/10.7910/DVN/X11EP6) · [guide](https://dataverse.harvard.edu/api/access/datafile/12050326)
- CES Cumulative: [doi:10.7910/DVN/II2DB6](https://doi.org/10.7910/DVN/II2DB6) · [guide v12](https://dataverse.harvard.edu/api/access/datafile/14076560) · [feather](https://dataverse.harvard.edu/api/access/datafile/14076522)
- OMB delineations: [2023 list 1](https://www2.census.gov/programs-surveys/metro-micro/geographies/reference-files/2023/delineation-files/list1_2023.xlsx) · [2020 list 1](https://www2.census.gov/programs-surveys/metro-micro/geographies/reference-files/2020/delineation-files/list1_2020.xls) · [2024 county Gazetteer](https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_counties_national.zip)
- ACS PUMS: [2024 1-Year files](https://www2.census.gov/programs-surveys/acs/data/pums/2024/1-Year/) · [PUMA definition](https://www.census.gov/programs-surveys/geography/guidance/geo-areas/pumas.html) · [2020 tract-to-PUMA](https://www2.census.gov/geo/docs/maps-data/data/rel2020/2020_Census_Tract_to_2020_PUMA.txt) · [Census API missing-key page](https://api.census.gov/data/missing_key.html)
- CPS: [Basic Monthly 2026](https://www.census.gov/data/datasets/time-series/demo/cps/cps-basic.2026.html) · [Oct 2026 CSV](https://www2.census.gov/programs-surveys/cps/datasets/2026/basic/oct26pub.csv) · [geography attachment](https://www2.census.gov/programs-surveys/cps/datasets/2026/basic/2025%20Geography%20Cover.pdf)
- BLS: [LAUS Handbook of Methods: calculation](https://www.bls.gov/opub/hom/lau/calculation.htm) · [`la.data.60.Metro`](https://download.bls.gov/pub/time.series/la/la.data.60.Metro)
- Literature: Mian, Sufi & Khoshkhou (2023), [Partisan Bias, Economic Expectations, and Household Spending](https://ideas.repec.org/a/tpr/restat/v105y2023i3p493-510.html), *REStat* 105(3) · Ansolabehere, Meredith & Snowberg (2014), [Mecro-Economic Voting](https://eriksnowberg.com/papers/Ansolabehere%20Meredith%20Snowberg%20Mecroecoromic%20Voting5.pdf), *Economics & Politics* 26(3) · Kudlyak & Miskanic (2024), [How Aware Is the Public of Labor Market Conditions?](https://www.frbsf.org/research-and-insights/publications/economic-letter/2024/09/how-aware-is-public-of-labor-market-conditions), FRBSF Economic Letter 2024-25
