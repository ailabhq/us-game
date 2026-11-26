# Prior art: forecast formats and scoring for continuous economic quantities

Ticket: [02-forecasting-prior-art](../issues/02-forecasting-prior-art.md). Researched 2026-11-26 against primary sources (platform source code, contract terms, official FAQs, papers). Claims are cited inline as [S#] (see Sources). `[INFERENCE]` marks my reasoning, not a source claim. `[UNVERIFIED]` marks things I could not confirm.

## TL;DR (for 04 format+scoring, 05 resolution, 07 agent league)

- **Format.** For one number, the field splits three ways: a **threshold ladder** ("above X?" binaries: Kalshi, ForecastBench, GJO bins), a **full CDF** (Metaculus: a 201-point CDF), or **quantiles** (COVID Forecast Hub style, via the WIS paper). A ladder scored with Brier at every strike and summed is a **discretised CRPS**, and GJO's ordered-bin rule is the same idea. So the three formats sit on one family of scores; they don't compete. [S12][S4][S15]
- **Scoring.** Log-based scores (Metaculus) are proper and drive the platform's Baseline and Peer scores. They punish a narrow miss without limit, though (a surprise print scores −65 against −4.7 in the worked example below), and Metaculus needs a pdf floor to cap them. **CRPS/WIS/pinball** are proper too, are measured **in the statistic's own units**, and fall back to **absolute error** for a point forecast. That makes them the easiest to read for non-statisticians, and they degrade gently on surprises. [S1][S15]
- **Skill vs Baseline.** Use a **difference** from the Baseline on each Release, which keeps the score proper. Avoid per-question ratios: ForecastBench found the percentage Brier Skill Score ranks badly (Spearman −0.05), and FRI had to retract a properness claim for its nonlinear Brier Index. Ratios are fine on aggregates, for display only. [S7][S8]
- **Fair League with patchy participation.** Plain averages mislead when Players skip Releases. Prior art: Metaculus Peer score with a coverage floor of 30 for medals; Metaculus ridge-regressed head-to-head skill for LLMs; ForecastBench's two-way fixed-effects "difficulty-adjusted Brier" plus a 50-day wait before ranking. [S1][S3][S7]
- **Revisions.** Every venue that settles on a scheduled U.S. release uses the **first print**. Kalshi: "Revisions … made after Expiration will not be accounted for". GJO: "resolved when relevant data are initially released". GDPNow and the Cleveland Fed nowcast are both graded against the first/advance estimate. The exception is ForecastBench: it resolves to the **latest available vintage**, which suits a benchmark but not a game. [S9][S10][S13][S14][S6]
- **Baselines worth listing.** "Same as last Release" (persistence). Prophet (ForecastBench's Naive Forecaster). Published nowcasts where they exist: GDPNow for GDP (final-nowcast MAE 0.76 pp, RMSE 1.15 pp against the advance estimate); Cleveland Fed for CPI/core CPI/PCE month-over-month. Metro-level BLS series have no public nowcast, so persistence/seasonal-naive Baselines carry those. [S6][S13][S14]
- **Recommended combo (detail in §5):** Forecast = **median + 80% range** (three numbers; easy for a human slider, trivial JSON for an agent). Score = **WIS** in the statistic's units. Release points = **Baseline WIS − Player WIS**, normalised per series. League rank = a difficulty-adjusted mean with a minimum-coverage prior.

## 1. Per-platform table

| Platform | Question format for a continuous quantity | Scoring rule | Revision / delay handling | Leaderboard metric | Engagement mechanics (documented, effect unmeasured) |
|---|---|---|---|---|---|
| **Metaculus** (main site) | Numeric/discrete "range" questions. The forecast is a CDF stored as 201 points (200 inbound bins) plus out-of-bounds mass where a bound is open. The UI builds it from up to 5 logistic components. Log-scale ranges via `zero_point`. [S2][S1b] | Log score on the pdf at the outcome, ÷2 for continuous. **Baseline score** = log ratio against a uniform pdf over the range (×100). **Peer score** = log ratio against the geometric mean of the others, ×100·N/(N−1). Both are time-averaged over the question's life. Spot variants score one instant. pdf floored with a uniform of height 0.01. [S1][S2] | Per question. Source defunct/in error → admins substitute an equivalent or annul. Methodology change → minor: use new data; substantial: old method or an alternate source, else annul. Ambiguous/Annulled → not scored. [S1b] | Tournaments: Σ Peer, prize ∝ (Σ Peer)², bootstrapped 95% CI on rank. Medals: Baseline (sum) or Peer (Σ Peer ÷ Σ coverage, coverage floored at 30). [S1][S1c] | Medals (top 1% gold), tournaments, a hidden community-prediction period so nobody can copy the crowd, comment/question-writing medals. [S1][S1c] |
| **Metaculus FutureEval / AI Benchmark** | Same question types (binary, numeric, discrete, MC) at 300–400 per 4-month season. MiniBench: ~60 questions every 2 weeks, "previously … programmatically made from curated data sources like FRED", now LLM-generated. Questions are open 3 h, one forecast each. [S3] | **Spot peer score**: only the last forecast before close counts. Log-based "to avoid problems associated with Brier". [S3] | MiniBench resolves only after the scheduled date, to avoid early-resolver bias. [S3] | Seasonal sum of spot peer. Separate model leaderboard: ridge regression on pairwise head-to-head Peer scores, spot-scored questions weighted ⅓, CIs by bootstrap, GPT-4o pinned at 0, each model scored only in its first year. [S3][S3b] | $50k/season plus $1k MiniBench; free credits; bots must post reasoning; no human in the loop, with code inspection. [S3][S1d] |
| **Good Judgment Open** | Binary, or **ordered bins** for quantities (e.g. FX rate "<6.30 / 6.30–6.35 / …"). [S4][S5] | Brier (0–2 multi-category form), averaged daily, carried forward. Ordered bins use the **Ordered Categorical Scoring Rule**: split at each bin edge into cumulative binary pairs, Brier each, average (= RPS-style, credits near-misses). [S4][S5] | "Resolved when relevant data are initially released; subsequent revisions … will not affect" resolution. Data questions are suspended at the end of the reference period while waiting for the report. Questions unresolved at challenge end roll into the next challenge. [S4] | **Relative Brier** = (own daily-avg Brier − median daily Brier) × participation rate. Skipped question = 0, so skipping isn't penalised. Lower is better. [S4] | Challenges; monthly-expiring "Frequent Forecaster" badge; rationale/upvote badges; written rationales shared with forecasts. [S4] |
| **ForecastBench** (FRI) | Auto-generated **binary** questions from datasets (FRED, DBnomics, ACLED, Wikipedia, yfinance…): "Will {series} have increased by {resolution_date} as compared to its value on {forecast_due_date}?" asked at several horizons (now 7/30/90/180/365 days). The current value is shown as a "freeze value". Market questions come from Polymarket/Kalshi/Metaculus. [S6][S6b][S6c] | Brier, then **difficulty-adjusted Brier**: two-way fixed effects b = α_forecaster + γ_question + ε, subtract γ̂, rescale so "always 0.5" = 0.25. Shown as **Brier Index** = (1 − √Brier) × 100%. [S7][S8] | Dataset questions "continuously resolved to the value from the latest available data", i.e. revised vintages count; the code fetches FRED observations with no real-time vintage parameters. Models join the leaderboard 50 days after submission. ≥95% coverage required; missing forecasts imputed 0.5. [S6][S6c][S6d] | Overall Brier Index = equal-weighted dataset/market difficulty-adjusted Brier, transformed. Built-in baselines: Naive (Prophet / market), Imputed, Always 0/0.5/1, Random. [S6d][S7] | Public leaderboard, a "projected LLM–superforecaster parity" chart, open submissions (≤3 per round). [S6e][S6d] |
| **Kalshi** (econ contracts) | A **ladder of binary strikes** per release: CPI m/m "Above −0.1% … Above 0.9%"; payrolls "Above −100,000 … Above 175,000" in 25k steps. Same structure for U-3 and GDP. Contract terms also allow "between" ranges. [S9][S9b] | Market price (not a scoring rule); $1 settlement per Yes. | **First print.** Expiration Value = value "as documented by the Source Agency on the Expiration Date". "Revisions … made after Expiration will not be accounted for." Trading stops 8:29 ET on release day. Latest expiration 3 months after the scheduled release. Fallbacks if nothing is published: CPI uses a formula from the last 12-month CPI; payrolls/U-3 use the last available month; GDP uses the previous quarter's latest estimate. [S9] | P&L (real money, out of scope). | Money. |
| **Polymarket** (econ markets) | Mutually exclusive **one-decimal buckets** for monthly CPI (e.g. "≤0.1%, 0.2%, 0.3%, 0.4%"); threshold markets for annual inflation ("more than 4% in 2026"). [S11] | Market price; settled by the **UMA Optimistic Oracle**: bonded proposal, challenge window, disputes go to a token-holder vote (24 h commit + 24 h reveal, 65% supermajority). [S11][S11b] | "Resolution … will take place upon release of the aforementioned data." If the month isn't released by the next month's scheduled release date, a fallback applies (text truncated in what I could retrieve). Explicit revision clause [UNVERIFIED]; [INFERENCE] first print, since it settles on release. [S11] | P&L. | Money. |
| **Atlanta Fed GDPNow** (Baseline reference) | Point nowcast of real GDP growth (SAAR) for the current quarter. Updated 6–7 times a month for ~90 days; final nowcast the business day before the BEA advance estimate. [S13] | Graded against the **advance (first) estimate**: final-nowcast MAE 0.76 pp, RMSE 1.15 pp (2011:Q3–2026:Q3). [S13] | No judgmental adjustments. Model code frozen for a quarter once it starts. Does not try to anticipate revisions. [S13] | n/a | Daily public number, history spreadsheet with a "TrackRecord" tab. [S13] |
| **Cleveland Fed inflation nowcast** (Baseline reference) | Point nowcasts of CPI, core CPI, PCE, core PCE: m/m, y/y and quarterly SAAR. Updated each business day ~10:00 ET. [S14] | Their charts compare against "the first available data release". Claimed more accurate than Blue Chip consensus for CPI (1999–2015). [S14] | Documents a special method for the missing Oct-2025 CPI (shutdown). [S14] | n/a | Public daily table. |

## 2. Platform details that matter for the game

### Metaculus (continuous questions and scores)
- The Baseline score for continuous questions in code: `100 * log(pmf[bucket] / baseline) / 2`. Here `baseline = (1 − 0.05·open_bounds)/(len(pmf)−2)` for inbound buckets and `0.05` for out-of-bounds. Binary: `100·log(p·N)/log(N)`. [S2]
- Peer score: `100 · N/(N−1) · log(p / geometric_mean_p)`, halved for continuous, so all Peer scores on a question sum to 0. [S1][S2]
- The Community Prediction's Peer score is positive by construction (an aggregate beats most of its inputs). That is why the CP is hidden for a period in tournaments: copying it would be a dominant strategy. [S1]
- The FAQ's empirical median scores (Nov 2023): Baseline +17 for binary and +14 for continuous; Peer median +2/+3. Best possible continuous Baseline is +183, worst −230, given the pdf floor and cap. [S1]
- **For us:** the "chance" Baseline is a uniform pdf over the question's range, so the score depends on how wide the author drew the range. [INFERENCE] For economic Releases a persistence Baseline is far more meaningful than uniform.

### Metaculus FutureEval skill model (how to compare Players who forecast different Releases)
- Pairwise model: `score_Ai − score_Bi = skill_A − skill_B + ε`, fitted by ridge regression with λ = σ²_error/σ²_skill. That pulls low-volume forecasters toward 0. Implementation in `scoring/management/commands/update_global_bot_leaderboard.py`. [S3b]
- Proposed extension: per-question "discrimination" D_i, for questions where skill can't show (a fair die). [S3b]

### ForecastBench (the closest prior art to "data-series questions")
- Dataset question template in code: `"Will {series_name} have increased by {resolution_date} as compared to its value on {forecast_due_date}?"`. The freeze value is "the latest value released in {series title}". [S6c]
- Resolution is `float(value_at_resolution_date > value_on_due_date)` against the stored series, refreshed nightly from FRED with no vintage pinning. [S6c][S6f]
- Series whose latest observation is more than a month stale are dropped ("some monthly series lag"). [S6c]
- Simulation results (Spearman with the true ranking):

  | Scenario | Difficulty-adjusted Brier | Peer | Absolute BSS | Raw Brier | Percentage BSS |
  |---|---|---|---|---|---|
  | Realistic tournament (models improve, difficulty drifts) | 0.91 | 0.81 | 0.78 | 0.64 | — |
  | Random sampling | 0.94 | 0.94 | 0.88 | 0.90 | −0.05 |

  [S7]
- Rankings on dataset questions stabilise within ~7 days (correlation >0.90); market questions need ~50. [S7]
- Paper-era findings: superforecasters scored Brier 0.096 vs the best LLM's 0.122. The top LLMs all had the crowd forecast in context. [S6]

### Kalshi contract mechanics (exact text)
- CPI Underlying: "the signed one-month, one-decimal percent change in the seasonally adjusted CPI-U … Revisions to the Underlying made after Expiration will not be accounted for." Payout is "strictly greater than <percent>". Expiration time is 8:31 AM ET on release day. [S9]
- Payrolls: "change in total nonfarm payroll employment reported by the BLS Monthly Employment Situation Report", strikes in steps of 1 within ±30,000,000, above/below/between. [S9]
- U-3: from Table A-15 / first sentence of the release. GDP: "seasonally adjusted annualized percent change in U.S. real GDP from the preceding quarter". [S9]

## 3. Scoring-rule comparison for one numeric Release value

Notation: y = published value; F = forecast CDF; for quantile forecasts, q_τ is the τ-quantile.

| Rule | Forecast input | Proper? | Units / what a non-statistician sees | Robustness | Baseline / skill form | Used by |
|---|---|---|---|---|---|---|
| **Brier on one threshold** | P(y > X) | Strictly proper [S6][S8] | 0–1, "squared probability units". FRI calls them hard to interpret and invented the Brier Index. [S8] | Bounded. Throws away distance: 0.31 and 0.9 score the same if both are > 0.3. | Brier Skill Score (BSS). Percentage BSS ranked badly in simulation. [S7] | ForecastBench, GJO, implicitly Kalshi |
| **Brier summed over a threshold ladder** (= discrete CRPS; GJO's OCSR is the averaged, ×2 form) | P(y > X_k) for k = 1..K (a CDF at the strikes) | Proper (a sum of proper scores) [INFERENCE] | Same as Brier, but rewards near-misses [S5]. With strikes spaced Δ apart, Σ Brier × Δ ≈ CRPS in the statistic's units. [INFERENCE from the CRPS definition in S15] | Bounded per strike. Insensitive outside the ladder. | Difference against the Baseline's ladder. | GJO (OCSR), Kalshi-style UI |
| **Log score** (pdf or bucket) | Full distribution / buckets | Strictly proper [S1][S15] | Nats or "points", sign not obvious: binary log score is always negative, which Metaculus found "unintuitive" and so rescaled into Baseline/Peer. [S1] | **Unbounded**: a confident miss is catastrophic (example below), so it needs a floor. Metaculus floors pdfs; FluSight truncated at −10, which makes it improper. "Local": ignores how close the miss was. [S1][S15] | Log ratio against Baseline/peers (Metaculus Baseline/Peer). | Metaculus |
| **CRPS** | Full CDF | Strictly proper [S15] | **Same units as the statistic.** Reduces to absolute error for a point forecast. Picture: area between the CDF and a step at y. [S15] | Bounded growth: ~linear in the miss distance, "less sensitive to occasional misguided forecasts". Can seem lenient. [S15] | Baseline CRPS − Player CRPS (same units), or ratio on aggregates. | Weather; COVID Hub via WIS |
| **Pinball / quantile loss; WIS** | A few quantiles, e.g. median + 80% interval | Proper for any non-negative weights [S15] | **Same units.** WIS = sharpness (interval width) + over/under-prediction penalties. With only the median, WIS = absolute error; with many intervals, WIS ≈ CRPS. [S15] | Bounded growth like CRPS. Coarse in the tails when only a few quantiles are asked for. | Difference against the Baseline; M5 used a *scaled* pinball loss (WSPL). [S15] | COVID-19 Forecast Hub, GEFCom2014, M4/M5 [S15] |
| **Brier Index** (display transform) | n/a | **Not proper** per question; approximately proper only over many questions. FRI retracted its properness claim. [S8] | 0–100%, 50% = always 50/50: very legible. | n/a | n/a | ForecastBench display |

### Worked example (my computation, scipy): monthly CPI, true print y = 0.2

| Forecast | CRPS / WIS (pp) | log pdf |
|---|---|---|
| Normal(0.25, σ = 0.10) | 0.033 | +1.26 |
| Normal(0.25, σ = 0.03) | 0.034 | +1.20 |
| Point forecast 0.3, e.g. the "same as last" Baseline (CRPS = absolute error) | 0.10 | — |
| 3-quantile forecast (0.1, 0.2, 0.3): pinball | 0.0067 | — |
| 3-quantile forecast (0.1, 0.2, 0.3): WIS | 0.013 | — |
| 3-quantile point (0.3, 0.3, 0.3): WIS (= absolute error) | 0.10 | — |

**Surprise print y = 0.6:**

| Forecast | CRPS | log pdf |
|---|---|---|
| Wide (σ = 0.10) | 0.29 | −4.7 |
| Narrow (σ = 0.03) | 0.33 | **−65** |

Takeaway [INFERENCE]: CRPS/WIS give a bad but bounded hit, readable as "you were ~0.3 pp off". The log score destroys the over-confident Player on one Release, so one shock (a strike month, a shutdown) dominates a season. That is good for strict calibration, bad for a casual game.

### Legibility ranking for non-statisticians [INFERENCE, grounded in S1/S8/S15 statements]
1. **Absolute error / WIS / CRPS in the statistic's units** ("off by 0.1 pp", "off by 40k jobs"). This is the only family where the number means something without a lesson. [S15]
2. **Points vs Baseline** (a positive number means you beat "same as last month"). This is what Metaculus does with log scores, and it works for any rule as long as it's a *difference*. [S1]
3. **Brier Index** style 0–100%: legible, but only after aggregation (not proper per Release). [S8]
4. Raw Brier and raw log score: least legible. Squared units; log is always negative for binary. [S1][S8]

## 4. Patterns for a mixed human+agent League

- **Coverage and skipping.** GJO gives 0 for skipped questions (skipping is free). Metaculus tournaments give 0 for missing but rank by sum (skipping is costly), and Peer medals divide by coverage with a floor of 30 so one lucky question can't win. ForecastBench requires ≥95% coverage from agents. [S4][S1][S1c][S6d] [INFERENCE] Humans will skip Releases and agents won't. A coverage-floored average (Metaculus style) or a difficulty-adjusted fit (ForecastBench/FutureEval style) is needed so agents don't win on volume alone.
- **Information parity.** ForecastBench gives LLMs the question set only 24 h before the deadline, while humans get 10 days. The top LLMs were the ones given the crowd forecast. [S6] Metaculus hides the CP early on. [S1] FutureEval forbids a human in the loop and requires bots to publish reasoning. [S3][S1d]
- **Temporal leakage.** "Pitfalls in Evaluating Language Model Forecasters" (arXiv 2506.00723) warns that past-data replay ("pastcasting") is contaminated for LLMs. This matters for the historical-replay onboarding idea. [S16][S3]
- **Spot vs time-averaged.** For one-shot Releases with a lock-in time, spot scoring (FutureEval) is the natural fit. Time-averaging (Metaculus main, GJO) rewards early and frequent updates but needs truncation rules for early resolution. [S1][S3][S4]

## 5. Three concrete format + scoring combinations

All three use the first print as the resolving value (matches Kalshi, GJO and the Fed nowcast track records; [S9][S4][S13]) and list Baselines alongside Players.

### Combo A (recommended v0): "Median + 80% range" → WIS → points vs Baseline
- **Forecast:** three numbers per Release: low (10th pct), mid (median), high (90th pct). Humans drag a 3-handle slider over the series chart. Agents send `{"q10":…, "q50":…, "q90":…}`.
- **Release score:** WIS with Bracher weights, in the statistic's units. It is proper for any fixed weights and equals absolute error when low = mid = high. [S15]
- **Points:** `100 × (WIS_Baseline − WIS_Player) / scale_series`, where `scale_series` is the persistence Baseline's historical mean absolute error for that series (MASE-like normalisation, so CPI and metro payroll Releases are comparable). A difference keeps the score proper. A fixed per-series scale is an affine transform, so properness survives. [INFERENCE; affine-preserves-properness per S8]
- **Card text (numbers from the worked example):** "CPI printed 0.2%. Your range 0.1–0.3 caught it, and your median hit it. Your score 0.013 pp vs Baseline 0.10 pp → +72 pts" (assuming a series scale of 0.12 pp).
- **League:** mean points per Release with a minimum-coverage prior (Metaculus floor-of-30 idea), or the ForecastBench two-way fixed-effects adjustment once there are enough Players. [S1c][S7]
- **Why:** best legibility, bounded surprises, trivially machine-readable, and calibration is visible (how often the 80% range caught the print).

### Combo B: "Strike ladder" (Kalshi-style) → summed Brier (discrete CRPS) → points vs Baseline
- **Forecast:** probabilities for "above X" at 5–9 preset strikes centred on the Baseline. The UI is a CDF sketch or a row of sliders. This mirrors Kalshi's CPI/payroll ladders [S9b] and GJO ordered bins [S5].
- **Release score:** Σ_k Brier_k × Δ_k (equivalent to GJO's OCSR up to a constant, and ≈ CRPS on the strike grid) [S5][INFERENCE].
- **Points:** Baseline ladder score − Player ladder score, scaled as in A.
- **Why / trade-off:** familiar to Kalshi/Polymarket users, and each strike reads as a yes/no bet. But it's 5–9 inputs instead of 3, and it's blind beyond the outer strikes.

### Combo C (onboarding / casual mode): "Beat the Baseline?" binary → Brier → Brier-Index display
- **Forecast:** one probability: "Will the print be above the Baseline's number?" This is ForecastBench's increase-vs-freeze-value template applied to Releases [S6c].
- **Release score:** Brier. Points = (0.25 − Brier) × 400, so 50/50 = 0 and perfect = +100: an affine transform of Brier, hence proper [INFERENCE]. Season summary shown as a Brier Index % [S8].
- **Why / trade-off:** one tap, great for a first turn, and agents need no distribution machinery. It throws away magnitude: a 0.3 pp surprise counts the same as 0.01. Use it as a tutorial or casual track, not as the main League metric.

**Rejected as the primary League score:**
- **Log score on a full CDF.** Most information-rich, but brittle on shocks (example above), needs a floor, and humans must draw a full distribution. Metaculus needs 5-component logistic mixtures in its UI. [S1][S1b]
- **Per-Release skill ratios** (1 − S_player/S_baseline per question). Unstable when the Baseline is near-perfect, and not proper. Ratio-type BSS ranked worst in ForecastBench's simulations. [S7][S8]

## Unverified / gaps
- Polymarket rule pages and docs are DNS-blocked from this workstation (`*.polymarket.com` resolves to `offre-illegale.anj.fr`, the French gambling regulator's block page), and I did not circumvent it. Polymarket facts come from web-search extracts of polymarket.com / gamma-api / docs.polymarket.com pages, which truncate. The exact fallback wording and any explicit revision clause are **unverified**.
- How well the engagement mechanics actually retain players (medals, badges, prizes) is not published in any source I read. The table lists mechanisms, not measured effects.
- Metaculus's own numeric-question revision policy is set per question in the resolution criteria; I found no site-wide "first print" rule (only source-change and methodology-change rules). [S1b]
- The ForecastBench FRED resolution vintage is inferred from code: no real-time params in `_fetch_observations`, plus the paper's "latest available data". [S6][S6c]

## Sources
- [S1] Metaculus Scores FAQ, source `front_end/src/app/(main)/help/scores-faq/page.tsx` — https://github.com/Metaculus/metaculus/blob/main/front_end/src/app/(main)/help/scores-faq/page.tsx (live page https://www.metaculus.com/help/scores-faq/ returns 403 to non-browser clients)
- [S1b] Metaculus FAQ source `front_end/src/app/(main)/faq/page.tsx` (range questions, bounds, ambiguous/annulled, source/methodology changes) — https://github.com/Metaculus/metaculus/blob/main/front_end/src/app/(main)/faq/page.tsx
- [S1c] Metaculus Medals FAQ source — https://github.com/Metaculus/metaculus/blob/main/front_end/src/app/(main)/help/medals-faq/page.tsx
- [S1d] Metaculus AIB rule strings `FABRulesRule1-4` — https://github.com/Metaculus/metaculus/blob/main/front_end/messages/en.json
- [S2] Metaculus scoring code — https://github.com/Metaculus/metaculus/blob/main/scoring/score_math.py ; https://github.com/Metaculus/metaculus/blob/main/scoring/constants.py ; CDF size `DEFAULT_INBOUND_OUTCOME_COUNT = 200` in https://github.com/Metaculus/metaculus/blob/main/questions/models.py
- [S3] Metaculus, "FutureEval Bot Tournament Resources Page" (updated 2026-11-17) — https://www.metaculus.com/notebooks/38928/futureeval-bot-tournament-resources-page
- [S3b] Metaculus, "The FutureEval model leaderboard" (2026-02-10) — https://www.metaculus.com/notebooks/42076/the-futureeval-model-leaderboard
- [S4] Good Judgment Open FAQ (scoring; question resolution #4, #10, #16; badges) — https://www.gjopen.com/faq
- [S5] Good Judgment, "Ordered Categorical Scoring Rule" (PDF) — https://goodjudgment.io/Training2/Ordered_Categorical_Scoring_Rule.pdf
- [S6] Karger et al., "ForecastBench: A Dynamic Benchmark of AI Forecasting Capabilities", arXiv:2409.19839v5 (ICLR 2025) — https://arxiv.org/abs/2409.19839
- [S6b] ForecastBench wiki, "How does ForecastBench work?" — https://github.com/forecastingresearch/forecastbench/wiki/How-does-ForecastBench-work%3F
- [S6c] ForecastBench FRED source — https://github.com/forecastingresearch/forecastbench/blob/main/src/sources/fred.py
- [S6d] ForecastBench Changelog (horizons, baselines, 50-day delay, ≥95% coverage, imputation, Brier Index) — https://github.com/forecastingresearch/forecastbench/wiki/Changelog
- [S6e] ForecastBench leaderboards page — https://www.forecastbench.org/leaderboards/
- [S6f] ForecastBench dataset resolution — https://github.com/forecastingresearch/forecastbench/blob/main/src/sources/_dataset.py
- [S7] ForecastBench technical report, "difficulty-adjusted Brier score" (Oct 2025) — https://www.forecastbench.org/assets/pdfs/forecastbench_updated_methodology.pdf
- [S8] FRI, "Making Forecasting Scores Easier to Interpret: Introducing the Brier Index" (2026-03-04, addendum 2026-03-05) — https://forecastingresearch.substack.com/p/introducing-the-brier-index
- [S9] Kalshi contract terms: CPI https://assets.kalshi.com/contract_terms/CPI.pdf ; Payrolls https://assets.kalshi.com/contract_terms/PAYROLLS.pdf ; U-3 https://assets.kalshi.com/contract_terms/U3.pdf ; GDP https://assets.kalshi.com/contract_terms/GDP.pdf ; series metadata via https://api.elections.kalshi.com/trade-api/v2/series/KXCPI (also KXPAYROLLS, KXU3, KXGDP)
- [S9b] Kalshi live events (strike ladders, `rules_primary`) — https://api.elections.kalshi.com/trade-api/v2/events?series_ticker=KXCPI&with_nested_markets=true ; https://api.elections.kalshi.com/trade-api/v2/events?series_ticker=KXPAYROLLS&with_nested_markets=true (queried 2026-11-26)
- [S10] (same as S9: the revision clause appears in every Kalshi econ contract above)
- [S11] Polymarket market pages (via search extracts; direct fetch blocked): https://polymarket.com/event/october-inflation-us-monthly ; https://polymarket.com/event/january-inflation-us-monthly ; https://gamma-api.polymarket.com/events/slug/october-inflation-us-monthly ; https://polymarket.com/event/how-high-will-inflation-get-in-2026 ; resolution docs https://docs.polymarket.com/polymarket-learn/markets/how-are-markets-resolved
- [S11b] UMA, "How does UMA work?" — https://docs.uma.xyz/protocol-overview/how-does-umas-oracle-work
- [S12] (format-family claim combines S2, S5, S9b, S15)
- [S13] Federal Reserve Bank of Atlanta, GDPNow page and FAQ — https://www.atlantafed.org/research-and-data/data/gdpnow
- [S14] Federal Reserve Bank of Cleveland, Inflation Nowcasting — https://www.clevelandfed.org/indicators-and-data/inflation-nowcasting
- [S15] Bracher, Ray, Gneiting, Reich, "Evaluating epidemic forecasts in an interval format", arXiv:2005.12881 (PLOS Comp Biol 2021) — https://arxiv.org/abs/2005.12881 ; it cites Gneiting & Raftery (2007) JASA 102:359–378, doi:10.1198/016214506000001437 for propriety of the quantile/interval score
- [S16] "Pitfalls in Evaluating Language Model Forecasters", arXiv:2506.00723 — https://arxiv.org/abs/2506.00723
