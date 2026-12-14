# Play a Scenario

A visitor plays a past Turn for practice in the Turn sheet: Warm-up 2019 and three others, each rebuilt as it stood at its Lock. They set Forecasts as on a live Question, press Reveal on Review, and see every Question settled on its first Print with Points beside Spread's. It needs no account, saves nothing to the server and never counts toward the League, Standing, Titles, Governors or Golden age; only the best and latest total stay on the device.

## Sub-features

- `sc-open` the Warm-up link in the first-visit strip, the Scenarios list, or `#scenario=<id>` opens the Scenario in the same dock, headed with its title and `As it stood at the Lock, Mon 13 May 2019 00:00 ET`; the account line under it (`[data-pr=account]`) reads `Scenario: practice, not counted`.
- `sc-play` the sheet has the live Question screens and chart (click, drag, type, Skip, Next, dots) but no countdown, no Save, no sign-in, no account menu; a Low, Median or High beyond 1,000,000,000 in either direction (`-99999999999` too) is refused in the field. The live sheet has no such limit: `1e12` typed on the open Turn raises no `field-error`.
- `sc-reveal` Review ends in Reveal; it settles every Question in the browser and shows all result cards, the totals for you and for Spread, and `best … · latest …`.
- `sc-share` the results carry a Share button (`[data-pr=share-scenario]`): a popover `Warm-up 2019 · results` with Copy link (`<origin>/#scenario=<id>`) and Download image (`scenario-<id>.png`, a 1600x900 card stamped `Scenario · practice`, `not counted in any League`).
- `sc-replay` Replay starts blank; the Scenarios list shows each Scenario's record or `not played yet`.
- `sc-live-untouched` the Turn chip stays the live Turn's and keeps counting down while a Scenario is in the dock; a played Scenario leaves the live Turn's strip and Warm-up link as they were.

## How to get to it (user POV)

- The first-visit strip's `New to this? Warm-up 2019, 4 Questions, results instantly` (`[data-pr=warmup]`) opens Warm-up 2019; it shows once the Scenario index loads.
- The `Scenarios ▾` button (`[data-pr=scenarios-toggle]`) in the sheet header lists all four (`[data-pr=scenario-open][data-id]`): `warmup-2019`, `lockdown-claims-2020`, `payroll-crash-2020`, `gas-spike-2022`.
- The refusal screen's `Play the Warm-up 2019 Scenario` (`[data-pr=warmup-play]`, see sign-in-choose-name.md) and a link with `#scenario=<id>`.

## Driving it with hb

Preconditions:

- Lane healthy, fresh browser (`browser.sh <lane> start <run>`), `source …/hb.env`. Any lane works; the recipe below was proved on the post-Lock lane, where the live chip reads `Turn 2026-W51 · locks in 4d 23h · 0 saved`.

- **Open (`sc-open`).** `hb goto /`, `hb wait-for '[data-pr=warmup]' 30`, `hb click-on '[data-pr=warmup]'`, `hb wait-for '[data-pr=brief]' 20`. `hb url` ends `scenario=warmup-2019`; `hb read '[data-pr=brief]'` → `A quiet week in May 2019: two state unemployment rates and two gasoline prices.`; `hb read '[data-pr=lock]'` → `As it stood at the Lock, Mon 13 May 2019 00:00 ET`; `hb read '[data-pr=question]'` → `Unemployment rate in Ohio, April 2019?`; `hb count '[data-pr=dot]'` = `4`.
- **Play (`sc-play`).** `hb count '[data-pr=save]:visible'`, `'[data-pr=signin]:visible'` and `'[data-pr=account-open]:visible'` are all `0`. `hb click-on '[data-pr=slot]'` sets the median (4.8 on Ohio). `hb fill-in '[data-pr=field-median]' 99999999999` → `hb read '[data-pr=field-error]'` = `That is too large to score. Low, Median and High must each be at most 1,000,000,000.`; `-99999999999` reads the same text. Then `hb fill-in` median 3.6, low 3.4, high 3.9; on each of the other three Questions `hb click-on '[data-pr=next]'` then `hb click-on '[data-pr=slot]'`. The Questions are Ohio and Texas unemployment (April 2019) and gasoline in California and Denver metro (week ending Mon 13 May 2019).
- **Reveal (`sc-reveal`).** Next on Question 4 opens Review, which ends in Reveal (`[data-pr=reveal]`); Review lists `4 Drafts · 0 skipped. Anything not answered counts as Naive.` and `Scenario: practice, not counted. Reveal settles it on the first Prints and keeps your best and latest Points on this device. Nothing is sent anywhere.` `hb click-on '[data-pr=reveal]'`, `hb wait-for '[data-pr=results]' 20` → `hb count '[data-pr=result]'` = `4`; the Ohio card reads `Print 4.3 percent · first seen Fri 17 May 2019 10:00 ET`, `Range 3.4 to 3.9, median 3.6, missed the Print`, `You −433 Spread +47`, with `data-points` `-433.333333`. With those four Drafts the totals read `−2,168` (`[data-pr=total-points]`) and `+84` (`[data-pr=total-spread]`), `[data-pr=total-record]` = `best −2,168 · latest −2,168 · practice, not counted`, and `hb count '[data-pr=turn-open]'` = `1`. Your own Forecasts give other totals; assert that the card's Print and the Spread total match the packet.
- **Replay and list (`sc-replay`).** `hb click-on '[data-pr=replay]'` → Question 1 again, `hb count '[data-pr=dot][data-state=draft]'` = `0`. `hb click-on '[data-pr=scenarios-toggle]'`, `hb wait-for '[data-pr=scenario-panel]' 10` → `hb count '[data-pr=scenario-open]'` = `4`, the played one reading `best −2,168 · latest −2,168 · practice, not counted` and the others `not played yet · practice, not counted`. `hb click-on '[data-pr=scenario-open][data-id=lockdown-claims-2020]'` → `Initial jobless claims in Kansas, the week ending Sat 21 Mar 2020?` with `hb count '[data-pr=history-gap]'` = `1` (the chart's dashed bridge over the unprinted week). The Warm-up, payroll and gas Questions 1 draw no gap.
- **Share (`sc-share`).** On the results, `hb count '[data-pr=share-scenario]'` = `1`; `hb click-on '[data-pr=share-scenario]'` opens `[data-pr=share-pop]` reading `SHARE THIS RESULT  Warm-up 2019 · results  Copy link Download image 1600×900 PNG`. `hb click-on '[data-pr=share-copy]'` then `hb clipboard` = `http://127.0.0.1:<port>/#scenario=warmup-2019` (status `Link copied to the clipboard`). `hb download '[data-pr=share-download]'` → `downloads/scenario-warmup-2019.png` (~246 KB), and `hb card-text` then reads `Scenario · practice · Warm-up 2019`, `SCENARIO · WARM-UP 2019`, `Warm-up 2019`, `<total> pts · `, `4 of 4 settled`, `Spread +84 pts · not counted in any League`. Read the card text only after the download (`hb card-text` before it printed `(no card drawn)`); `hb key Escape` closes the popover.
- **Live untouched (`sc-live-untouched`).** In the Scenario `hb read '#pr-chip' aria-label` still reads the live Turn (`Turn 2026-W51 · locks in 4d 23h · 0 saved`). After `hb goto /` on a fresh load the chip still reads the live Turn and `hb count '[data-pr=warmup]'` = `1`: the strip and its Warm-up link are not spent by playing.
- **Unknown id.** A fresh load of `/?x=1#scenario=nope` lands on Question 1 of the open Turn with no `[data-pr=brief]`; `events.jsonl` records one 404 for `data/game/scenarios/nope.json`, expected.
- **Proof.** `hb shot` on the results and the list. No D1 readback applies: a Scenario saves nothing on the Worker.

## Gotchas

- A Scenario's Drafts are held in memory only (`docs/agents/drive.md`), so a reload starts blank. A `hb reload` on an open Scenario keeps it open (observed).
- The Scenario's totals depend on what you typed; only the Prints, the Spread totals and the record format are fixed by the packet.
- `hb goto '/#scenario=nope'` from a page that has a Scenario open left the URL and the open Scenario unchanged (observed); use a fresh load (change the query, as above) to see the unknown-id landing.
- `hb` has no way to read `localStorage`; prove the record through `[data-pr=total-record]` and the list's `[data-pr=scenario-record]`.
- The live-chip lines assume a browser that has not played the week. In `journey-week.sh`'s browser (signed in as Ada on a post-Lock lane) the chip reads `Release week · −628 pts` in and out of a Scenario, and `[data-pr=warmup]` counts 0 on a reload because that browser has already interacted (the strip is first-visit only); the Scenario itself plays the same.
