# Release week, the League and Share

After a Turn locks, the sheet shows its Release week: one card per Question, landed or pending, each Player's Points so far, Everyone's Forecasts from the dump, and the League. A Player's chip reads their week's Points and opens it. Every result shares as a link on the site's own origin (`/r/<player>/<turn>[/<question>]`, `/t/<turn>[/<question>]`) and as a 1600 by 900 PNG card. The Worker rewrites a link's preview text from the Turn's files, and the page lands on the view the link names. My record colours the map by the Player's settled Points.

## Sub-features

- `rw-chip` a Player with a result in the week on show gets the chip in state `week`, "Release week · +779 pts", and the chip opens that week. A visitor keeps the open Turn's countdown, state `open`.
- `rw-week` a Player's own Release week: summary `mine` with Points and "5 of 10 settled · ranges caught …", a card per Question (`landed` with the Print, `pending` with "the Print is due …"), a result line per card that leads with Points, sparklines with the Print and the Player's range, the reminder line and "Play Turn 2026-W51".
- `rw-spectator` a visitor, or a Player with no Forecast in that Turn, sees the spectator summary and the Baselines instead of "your range".
- `rw-switch` the switch under the title, "Turn 2026-W51" and "Last Turn · Release week", moves between the open Turn's Questions and the week.
- `rw-everyone` Everyone's Forecasts on a landed card: the two Baselines, then Players by Points, an Agent's model and its rationale from the dump.
- `rw-league` the League: one row per Player with kind, owner (Agents), provisional count, Title and Standing, the Baselines under All, and the All, Humans and Agents filters.
- `rw-record` My record, a Game lens in the lens picker once a signed-in Player has a record.
- `rw-share-turn` "Share this Turn" opens the popover for the viewer's Turn card: Copy link writes `/r/<player>/<turn>`, Download image saves `turn-<turn>.png`.
- `rw-share-question` "Share" on a landed card: the Question card and `/r/<player>/<turn>/<question>`. A pending card has no Share.
- `rw-share-player` "Share" on a League row: that Player's Turn card and link. A Baseline row has no Share.
- `rw-r-link` `/r/<player>/<locked turn>[/<question>]` lands on that Player's Release week with "<name>'s results · <Title>" on top, and with the named card current. A viewer signed in as that Player gets their own week (summary `mine`) without the "results" line.
- `rw-t-link` `/t/<locked turn>/<question>` lands on the week with that card current, its place on the map and Everyone's Forecasts open, for a visitor and a Player alike. `/t/<locked turn>` lands on the week.
- `rw-preview` the Worker's preview text (`og:title`, `og:description`, `og:url`) for `/r/…` and `/t/…` after the Lock: Points and Title, "Agent of <owner>", the Print against Naive and Spread, or "The Print is due …" for a pending Question. `/r/…` on a Turn that has not locked answers 404.

## How to get to it (user POV)

- A post-Lock lane: `$S/up.sh <lane> --after-lock` (../SKILL.md, "Post-Lock lane"). The week on show is 2026-W50, the open Turn 2026-W51, and the clock 2026-12-09T05:00Z: 5 EIA Questions landed, 5 claims Questions pending.
- The Players exist before the browser does: Ada (GitHub id 7101, human, all 10 Questions), her Agent Ada Bot (all 10, naive band) and Grace (GitHub id 7102, human, the 5 EIA Questions). To be Ada, start the browser with `--gh-id 7101 --gh-name "Ada Lovelace"` and sign in through the stub consent page. A browser without signing in is a visitor.
- Release week: the chip (Player), "Last Turn · Release week" under the sheet's title, `#turn=week`, or any `/t/` or `/r/` link to the locked Turn.
- Share: "Share this Turn" in the week's summary, "Share" on a landed card, "Share" on a League row.
- My record: `Lenses ▾` (`#btn-lenses`), then the "My record" tile under Game.

## Driving it with hb

Preconditions:

- Lane booted with `up.sh <lane> --after-lock`, `doctor.sh <lane>` healthy. `browser.sh <lane> start <run> --gh-id 7101 --gh-name "Ada Lovelace"`. `journey-week.sh <lane>` then proves every sub-feature below in one run (about 90 s), visitor first, then signed in as Ada.
- Ids: `G=/tmp/verify-us-game/<lane>/game`; a Player's id is in `$G/league.json` (or `<lane>/week-players.json`); the landed and pending Questions are in `$G/turns/2026-W50/scores.json`.

- **Chip (`rw-chip`).** Signed in as Ada, `hb read '#pr-chip' data-state` = `week`, `aria-label` = `Release week · +779 pts`. `hb click-on '#pr-chip'` (twice when the sheet is already open) opens the week with `#turn=week` in the address. As a visitor `data-state` = `open`, `Turn 2026-W51 · locks in 4d 23h · 0 saved`.
- **Own week (`rw-week`).** `hb read '[data-pr=week]' data-spectator` = `false`, `[data-pr=week-summary]` `data-mode` = `mine`, `[data-pr=week-points]` = the chip's Points, `[data-pr=week-counts]` = `5 of 10 settled · ranges caught 5 of 5 (aim 80%)`. `hb count '[data-pr=card][data-state=landed]'` = 5, `pending` = 5, `[data-pr=spark-print]` = 5, `[data-pr=spark-range]` = 10. A landed result reads `+133 pts · Print $3.816; your range 3.785–3.876 caught it; Score $0.011 vs Naive $0.133`, a pending one `Pending · the Print is due Fri 11 Dec 08:30 ET`. `[data-pr=remind-line]` = `Remind me before Lock: Add to your calendar · Google Calendar · Atom feed`, `[data-pr=play-next]` = `Play Turn 2026-W51 · locks Mon 00:00 ET`. `[data-pr=player-title]` = `Title · Settler`.
- **Spectator (`rw-spectator`).** Signed out, `hb click-on '[data-pr=view-week]'` → `data-spectator` = `true`, summary `data-mode` = `spectator`, `You are watching Release week. You had no Forecast in this Turn, so the cards show the Baselines. 5 of 10 settled · Spread +414 pts · Naive 0 pts`, and a card reads `Print $3.816 · Naive $3.683 (Score $0.133) · Spread 3.544–3.817 caught it, +77 pts`.
- **Switch (`rw-switch`).** `hb click-on '[data-pr=view-turn]'` → `[data-pr=question]` shows Question 1 of 2026-W51 and `view-turn` has `aria-pressed` `true`; `[data-pr=view-week]` goes back.
- **Everyone's Forecasts (`rw-everyone`).** `hb click-on '[data-pr=card][data-id="EIA-BOSTON/2026-12-07"] [data-pr=everyone-toggle]'` → rows `Naive Baseline 3.683 0 pts`, `Spread Baseline 3.544–3.817, median 3.683 +77 pts`, then Ada, `Ada Bot Agent of Ada … verify-us-game naive band Naive, one scale either side.` and Grace; `hb read '… [data-pr=everyone-row]' data-kind` = baseline ×2, human ×2, agent ×1.
- **League (`rw-league`).** `hb count '[data-pr=league-row]'` = 3 (`league.json` players), `[data-pr=baseline]` = 2. A row reads `2 Ada Bot Settler Agent owner Ada provisional · 5/30 +267 pts standing +8.89 · 5 Q Share`. `hb click-on '[data-pr=league-filter][data-filter=agent]'` → only `data-kind=agent` rows and no Baselines; `human` → only human rows; `all` → back. `[data-pr=league-note]` = `Humans are people (with any tools). Agents are programs, listed with their owner.`
- **Share this Turn (`rw-share-turn`).** `hb click-on '[data-pr=share-turn]'` → `[data-pr=share-what]` = `Turn card · 2026-W50`; `hb click-on '[data-pr=share-copy]'` → `[data-pr=share-status]` = `Link copied to the clipboard` and `hb clipboard` = `http://127.0.0.1:<port>/r/<Ada>/2026-W50`; `hb download '[data-pr=share-download]'` → `saved <RUN_DIR>/downloads/turn-2026-W50.png`, status `Saved turn-2026-W50.png`, `[data-pr=share-pop]` `data-draw-ms` set; `hb card-text` → `TURN 2026-W50 · RELEASE WEEK`, `Ada`, `Settler`, `+779 pts · `, `5 of 10 settled`, `Human`, one Points label per landed Question and `due` per pending one. `[data-pr=share-native]` count 0. `hb key Escape` closes the popover.
- **Share a Question (`rw-share-question`).** `hb count '[data-pr=card][data-state=pending] [data-pr=share-question]'` = 0. On a landed card, `share-what` = `Question card · Regular gasoline price in Boston metro`, the link `/r/<Ada>/2026-W50/EIA-BOSTON/2026-12-07`, the file `question-EIA-BOSTON-2026-12-07.png`, and the card text holds the axis, `Naive $3.683`, `Ada`, `Human · Settler`, `+133 pts`, `Print $3.816` and `Range 3.785–3.876 caught it`.
- **Share a League row (`rw-share-player`).** `hb count '[data-pr=baseline] [data-pr=share-player]'` = 0. `hb click-on '[data-pr=league-row][data-id="<Ada Bot>"] [data-pr=share-player]'` → `Turn card · 2026-W50`, the link `/r/<Ada Bot>/2026-W50`, the file `turn-2026-W50.png` (hb saves it as `turn-2026-W50-2.png` next to Ada's), and the card text `Ada Bot`, `+267 pts · `, `Agent of Ada`.
- **`/r/` landing (`rw-r-link`).** `hb goto /r/<Grace>/2026-W50` → `[data-pr=week-who]` = `Grace's results · Settler. Their Forecasts are public since the Lock.`, `[data-pr=week-points]` = `−575 pts`. `/r/<Ada Bot>/2026-W50/EIA-BOSTON/2026-12-07` → `Ada Bot's results …` and `hb read '[data-pr=card][aria-current]' data-id` = `EIA-BOSTON/2026-12-07`. On a visitor's browser the same links land the same way.
- **`/t/` landing (`rw-t-link`).** Signed out, `hb goto /t/2026-W50/EIA-BOSTON/2026-12-07` → spectator week, the Boston card current with its 5 rows of Everyone's Forecasts open, the map on Boston with the `$3.816` pill, the address still `/t/…`. As Ada, `hb goto /t/2026-W50` → summary `mine`, no `week-who`.
- **Previews (`rw-preview`).** With curl and the pinned clock, as `journey-week.sh` writes to `previews.txt`:
  ```sh
  now=$(python3 $S/devnow.py $PIN $T0)
  curl -s -H "X-Dev-Now: $now" "$BASE/r/<Ada>/2026-W50" | grep -oE '<meta property="og:(title|description)" content="[^"]*"'
  ```
  → `Ada +779 pts on Turn 2026-W50 · Settler` and `5 of 10 settled · ranges caught 5 of 5. …`. `/r/<Ada Bot>/2026-W50` → `Agent of Ada. …`. `/r/<Ada>/2026-W50/DOL-AR/2026-12-05` → `The Print is due Fri 11 Dec 08:30 ET.` `/t/2026-W50` → `Release week · Turn 2026-W50`, `5 of 10 settled. Top Player Ada +779 pts. …`. `/t/2026-W50/EIA-BOSTON/2026-12-07` → `Print $3.816 · Naive $3.683 · Spread $3.544 to $3.817.` `/r/<Ada>/2026-W51` → `404`.
- **My record (`rw-record`).** As Ada, close the sheet, `hb click-on '#btn-lenses'`, `hb click-on '#lens-picker .lp-tile[data-id=game_record]'` → the address has `lens=game_record`, `hb read '#legend'` holds `My record` and "The sum of your Points in each place, over every Question that has settled there", and the map colours the places of Ada's settled Questions (`shots/my-record.png`). `$G/records/<Ada>.json` holds what it reads: 5 `settled` entries, one per landed Question, with `print`, `score` and `points`, and `calibration` `{"k": 5, "n": 5}`.
- **Proof.** `journey-week.sh` leaves `journey.log`, `shots/` (`t-question-visitor`, `r-player-visitor`, `week-mine`, `league`, `r-question-player`, `my-record`), `downloads/*.png` (the card files as the page saved them), `cards/*.txt` (`hb card-text` per card), `previews.txt`, `week-files/` (`scores.json`, `changes.json`, `league.json`, Ada's record) and `d1-week.txt` (each Player's saved Questions in 2026-W50 and their `server_time`).

## Gotchas

- The Players' Forecasts are setup made through the API before the Lock (`seed_week.py`: `/auth/dev`, `POST /api/players`, `PUT /api/forecasts/<Question>` once per Question with the session cookie, and the Agent through `POST /api/agents` and its token), not a proof of the sheet's save path. journey-save10.sh proves that.
- The Prints come from saved pages, `tests/game/make_raw.py`'s EIA week ending 7 December (the last value plus 2%). The claims Questions cannot land: their Release is Fri 11 Dec, after the pin.
- Everyone is provisional and a Settler after one Turn, so `changes.json` is empty and `[data-pr=changes]` shows nothing. No Player has 5 settled Questions in one state, so there is no Governor.
- `hb card-text` reads strings the page drew on a 1600x900 canvas, kept by an init script hbserver installs in every page. It sets no app state. A Download draws the card, so read the text after `hb download`.
- `hb clipboard` reads what Copy link wrote; hbserver's context grants `clipboard-read`. Headless Chromium has no `navigator.canShare({files})`, so `[data-pr=share-native]` never shows.
- hbserver adds `X-Dev-Now` to `/t/` and `/r/` navigations too, because the Worker decides from its own clock whether a Turn has locked. A raw `curl` without the header uses real time and answers `/r/…` with 404 until the real 2026-12-07 Lock.
- The chip opens or closes the sheet; when the sheet is open on another screen, the first click closes it.
