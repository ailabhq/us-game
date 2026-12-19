# Review and save

Review lists the Turn's 10 Questions with what each will count as: a Draft, a skip ("→ Naive"), a saved Forecast with its version and receipt, or nothing. A Player saves every Draft with one button; each save appends a version on the server and the row turns into "Saved median … · vN · receipt …". A saved Forecast can be edited into a new version or withdrawn, which counts as a skip.

## Sub-features

- `rs-review` Review shows 10 rows with their states and the one action button under them.
- `rs-save` "Save N Forecasts" PUTs every Draft; rows turn `saved` with `v1` and a receipt; the chip reads `· 10 saved`; D1 holds the versions.
- `rs-edit` Edit on a saved Question turns it into a Draft; saving it makes version 2.
- `rs-withdraw` Withdraw on a saved Question appends a tombstone; the dot is `skip` and Review says "Skipped → Naive".
- `rs-save-error` a failed PUT leaves its row `error` with "· not saved: <reason in words>", and the save bar turns `error` with `[data-pr=save-error]` saying how many were not saved.
- `rs-remind` a Player's first save earns "Remind me before Lock?" on Review once per device, with calendar and feed links.

## How to get to it (user POV)

- The `✓` dot (`[data-pr=dot-review]`), `Review →` on Question 10, a row's Question via its dot, or `#turn=review`.
- Saving needs a Player: signed out it shows `Sign in with GitHub to save`, signed in without a name `Choose your name` (see sign-in-choose-name.md).
- The reminder links also sit in Rules: open it with the `?` button (`[data-pr=rules-open]`); the links are in `[data-pr=remind-rules]`, absent from the page until Rules is open.

## Driving it with hb

Preconditions:

- Lane healthy; browser signed in as a Player with Drafts. `journey-save10.sh` reaches this state and then proves `rs-save` end to end.

- **Review (`rs-review`).** `hb click-on '[data-pr=dot-review]'` → `hb count '[data-pr=row][data-state=draft]'` = number of Drafts; unanswered rows read `Not answered → Naive`; `hb read '[data-pr=save]'` = `Save 10 Forecasts` (`Save 1 Forecast` for one).
- **Save (`rs-save`).** `hb click-on '[data-pr=save]'` (the button in the save bar at the sheet's foot, on Review or any Question); poll `hb count '[data-pr=row][data-state=saved]'` until 10 (about 2 s); `hb count '[data-pr=save-error]:visible'` = `0`; `[data-pr=bar]` `data-state` = `done`, text `✓ 10 saved on the site`; a row reads `1 dollars per gallon California, the week ending Mon 30 Nov 2026 Saved median 5.659 (5.501 to 5.817) · v1 · receipt 708e…` (the receipt hashes the Forecast and its pinned `server_time`, so its four hex digits differ per run); `hb read '#pr-chip' aria-label` contains `· 10 saved`. D1: `$S/proof-saved.sh <lane> "<name>"` → `PASS: D1 holds 10 live Forecasts …`, one row per Question with `version 1`, the typed values and a `server_time` on the pinned clock.
- **Edit (`rs-edit`).** `hb click-on '[data-pr=row][data-i="0"]'` opens Question 1 with `hb read '[data-pr=saved]'` = `Saved: median … · v1 · receipt … Edit`, Skip hidden and `[data-pr=withdraw]` shown. `hb click-on '[data-pr=edit-saved]'`, `hb fill-in '[data-pr=field-median]' 5.22` → chip `… · 1 draft · 10 saved`, `[data-pr=save]` = `Save 1 Forecast`; `hb click-on '[data-pr=save]'`, `hb click-on '[data-pr=dot-review]'` → the row reads `Saved median 5.220 (… to …) · v2 · receipt …`; D1 has the new version row.
- **Withdraw (`rs-withdraw`).** On a saved Question `hb click-on '[data-pr=withdraw]'` → `[data-pr=saved]` hidden (`hb count '[data-pr=saved]:visible'` = `0`; a plain `hb count` still sees the hidden element), dot `data-state` = `skip`, `[data-pr=skipped]` = `Withdrawn. Your saved Forecast is removed and this Question counts as Naive. …`, the bar `✓ 9 saved on the site`, Review row `Skipped → Naive`, chip count −1. D1: `$S/d1.sh <lane> "SELECT version, tombstone FROM forecast_versions v JOIN players p ON p.id = v.player_id WHERE p.display_name = '<name>' AND question_id = 'EIA-CA/2026-11-30'"` → last row `tombstone 1`, and `proof-saved.sh` no longer counts it.
- **Save error (`rs-save-error`).** Make one Question lock under the open sheet: the operator sync moves its Lock to a whole minute just ahead of the pinned clock, and the sheet still offers Save because it checks the packet's Lock.
  ```sh
  now=$(python3 $S/devnow.py $PIN $T0)
  lock=$(python3 -c "import datetime as d,sys;t=d.datetime.fromisoformat(sys.argv[1].replace('Z','+00:00'))+d.timedelta(minutes=2);print(t.strftime('%Y-%m-%dT%H:%M:00.000Z'))" "$now")
  curl -s -X PUT -H 'Authorization: Bearer dev-ops-token' -H 'Content-Type: application/json' -H "X-Dev-Now: $now" \
    -d "{\"questions\":[{\"id\":\"EIA-CHICAGO/2026-11-30\",\"turn\":\"2026-W49\",\"lock_at\":\"$lock\"}]}" "$BASE/api/ops/questions"   # {"changed":["EIA-CHICAGO/2026-11-30"]}
  ```
  `lock_at` must be a whole minute (`bad_question` otherwise). As a signed-in Player, Draft Questions 1 and 2, wait until `devnow.py` passes `$lock`, then Save → row 0 `saved`; row 1 `data-state` `error`, `… · not saved: This Question has locked and takes no more Forecasts.`; `hb read '[data-pr=save-error]'` = `1 Forecast not saved · your Drafts are kept, and Review says why`; `[data-pr=bar]` `data-state` `error`; `[data-pr=save]` = `Save 1 Forecast`; one 409 `http_error` in `events.jsonl`; `proof-saved.sh <lane> "<name>" 1` passes. That Question stays locked in the lane, so do this last.
- **Remind (`rs-remind`).** In a fresh browser, a Player's first save (from Review or a Question's bar) earns the offer; the next time Review renders, `hb read '[data-pr=remind]'` starts `Remind me before Lock?` and ends with a `No thanks` button (`[data-pr=remind-dismiss]`). It goes once Review is left and is not offered again on that device. "First" means the server session has no saved Forecast yet (`has_saved_forecast` false): a Player who already saved anywhere, such as Ada on a post-Lock lane, never earns it on a new device, so drive it with a Player who has saved nothing (a post-Lock lane `--gh-id 9101 --gh-name "Remy Remind"` and a new name works). A page reload after the save also loses the offer (observed 2026-12-19: a first save from a Question's bar, `hb reload`, then Review showed none, though `docs/agents/drive.md` says an earned offer survives a reload; the page's own doc is the one to settle). Links: open Rules first (`hb click-on '[data-pr=rules-open]'`), then `hb read '[data-pr=rules] [data-pr=remind-webcal]' href` = `webcal://127.0.0.1:<port>/data/game/locks.ics`, `remind-google` = `https://calendar.google.com/calendar/r?cid=webcal%3A%2F%2F127.0.0.1%3A<port>%2Fdata%2Fgame%2Flocks.ics`, `remind-atom` = `http://127.0.0.1:<port>/data/game/feed.xml`. Without opening Rules the read answers `(no match)`.
- **Proof.** `hb shot review-saved` after the save, plus `d1-proof.txt`.

## Gotchas

- Saved rows come from the server: a returning Player sees them after sign-in in a fresh browser, which is the honest check that a save persisted beyond localStorage.
- Edit makes the saved Forecast a Draft with the saved values. Changing the median by typing over it keeps the range only if the field never goes empty (see forecast-a-question.md); a Draft whose range collapsed saves `low = median = high`.
- Every Draft is saved by the one button; there is no per-row save.
- `server_time` and the receipts use the pinned clock (2026-11-27T21:…Z), not today.
