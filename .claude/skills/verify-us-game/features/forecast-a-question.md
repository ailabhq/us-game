# Forecast a Question

The Turn sheet docks beside the map and shows one Question at a time: a chart of the Series' history with Naive's dot and Spread's band, and an empty next-period slot. The visitor sets a median and an 80% range by clicking or dragging in the slot, or by typing Low, Median and High. The result is a Draft kept on the device, signed in or not, until it is saved or the Turn locks.

## Sub-features

- `fq-open` the sheet docks on landing on Question 1 and the Turn chip reads `Turn 2026-W49 · locks in … · 0 saved`.
- `fq-click` a click in the slot sets the median; Low and High then sit at it.
- `fq-drag` a drag in the slot with no range open centres a symmetric range where the press lands (the press sets the median); once a range is open, a press in the slot moves the nearer end instead.
- `fq-type` typing Median, then Low and High, sets the Draft (Low and High are disabled until there is a median).
- `fq-refuse` a Low above the median, a High below it, or a negative value on a non-negative Series is refused in the field.
- `fq-keys` with a handle focused, ArrowUp/ArrowDown step it (Shift: ten steps); ArrowLeft/ArrowRight still move between Questions.
- `fq-nav` Next, Back, Skip, the progress dots, ←/→ with focus in the sheet but not in a Low, Median or High field, `#turn=<n>`, and a click on a Question's place on the map (`place.js` `questionAt`) move between Questions.
- `fq-draft-kept` Drafts and skips survive a reload (`localStorage["predict:drafts:2026-W49"]`); the chip counts Drafts and saved Forecasts, not skips.

## How to get to it (user POV)

- Land on `/` with no `city`, `state`, `view`, `advisor`, `scenario` or `turn` in the hash: the sheet docks on Question 1.
- The Turn chip `#pr-chip` in the top bar toggles the sheet.
- A link with `#turn=<n>` opens Question n.
- A path link `/t/2026-W49` opens the sheet on Question 1, and `/t/2026-W49/<Question id>` (the id with its `/`) on that Question, both with the first-visit strip. The Worker serves them with the Turn's or the Question's preview in `og:title`/`og:description` (`Turn 2026-W49 · forecast 10 U.S. numbers`, `Locks Mon 30 Nov 00:00 ET. …`), and 404 for a Question the Turn does not hold. A raw `curl` of these needs `-H "X-Dev-Now: …"` (../SKILL.md, "Clock pin"): without it the Worker uses real time, where W49 has locked and settled, and answers `Release week · Turn 2026-W49` / `10 of 10 settled. …` instead.

## Driving it with hb

Preconditions:

- Lane healthy, fresh browser (`browser.sh <lane> start <run>`), `source …/hb.env`.

- **Open (`fq-open`).** `hb goto /`, `hb wait-for '#pr-chip' 30`. `hb read '#pr-chip' aria-label` → `Turn 2026-W49 · locks in 2d 7h · 0 saved`; `hb read '[data-pr=question]'` → `dollars per gallon in California, the week ending Mon 30 Nov 2026?`; `hb read '[data-pr=dot][aria-current]' data-i` → `0`; `hb count '[data-pr=strip]'` → `1`; the strip also holds `[data-pr=agent-link]` (`Bring an Agent → agents.md`) and, once the Scenario index loads, `[data-pr=warmup]` (`New to this? Warm-up 2019, 4 Questions, results instantly`, `hb count` `1`); `hb read '[data-pr=coach]'` → `click: median · drag: 80% range ×`; `hb count '[data-pr=field-low]:disabled'` → `1`.
- **Click (`fq-click`).** `hb click-on '[data-pr=slot]'` → `median-handle`, `low-handle` and `high-handle` `data-value` all read 5.659 (the slot's centre for EIA-CA) and `hb count '.pr-handle-idle'` = `2`; `[data-pr=dot][data-i="0"]` `data-state` = `draft`; the chip reads `… · 1 draft · 0 saved`; the strip is gone and the coach mark reads `dot = Naive, band = Spread ×`.
- **Drag (`fq-drag`).** `read x y w h < <(hb box '[data-pr=slot]')`, then `hb drag $((x+w/2)) $((y+h/2)) $((x+w/2)) $((y+h/2-40))` → `median-handle`, `low-handle`, `high-handle` `data-value` read e.g. 3.647 / 3.366 / 3.928 on EIA-FL: equal distance either side. The press point is the median: the same drag started a quarter of the way down the slot on Question 4 (EIA-OH) read 4.277 / 3.889 / 4.665 (observed 2026-12-18), and with a range open (2.5 / 2.8 / 3.1 typed on that Question) a drag pressed near the top of the slot moved only High (to 4.717; Low and the median unchanged).
- **Type (`fq-type`).** `hb fill-in '[data-pr=field-median]' 3.806`, `hb fill-in '[data-pr=field-low]' 3.547`, `hb fill-in '[data-pr=field-high]' 4.064` → `hb read '[data-pr=field-low]' value` etc. echo them (rounded to the Series' decimals once the field loses focus); dot `draft`.
- **Refuse (`fq-refuse`).** On Question 4, `hb fill-in '[data-pr=field-median]' 2.8`, then `hb fill-in '[data-pr=field-low]' 3` → `hb read '[data-pr=field-low]' aria-invalid` = `true` and `low-handle` stays `2.8` (no error text for this case). `hb fill-in '[data-pr=field-median]' -1` → `aria-invalid` `true`, `hb read '[data-pr=field-error]'` = `This Series can't be negative. Low, Median and High must each be 0 or more.`, and the Draft stays: dot `data-state` `draft`, `hb count '[data-pr=median-handle]:visible'` = `1`. (`median-handle` `data-value` keeps its last number even when the Draft is gone, so it proves nothing here.) The note stays after the field is left, until the next edit or Question, so the first `hb click-on '[data-pr=next]'` right after moves on.
- **Navigate (`fq-nav`).** `hb click-on '[data-pr=next]'` → `aria-current` index +1; `[data-pr=back]` −1; `[data-pr=skip]` marks the dot `skip` and moves on; `hb click-on '[data-pr=dot][data-i="3"]'` jumps; `hb goto '/#turn=3'` opens Question 3; `hb key ArrowLeft` right after clicking a dot goes back one, and does nothing from inside a Low, Median or High field (after `hb click-on '[data-pr=field-median]'` the index stays). Next on Question 10 reads `Review →`. A click on a Question's place on the map jumps to that Question, and a click on the place already shown does nothing. `hb` cannot locate a place, so read its pixel from the last `shots/NNN.png` (1280x800): with the camera at `#at=4362,1487,-0.78`, after `hb goto '/#turn=1'`, `hb click 690 700` landed in Arizona and `aria-current` read `7` (`initial claims in Arizona`). Observed 2026-12-19; the pixel moves with the camera.
- **Kept (`fq-draft-kept`).** Draft one, skip one, `hb reload`, `hb wait-for '[data-pr=question]' 30` → `hb read '[data-pr=dot]' data-state` lists the same `draft`/`skip` states.
- **Keys (`fq-keys`).** A click does not leave focus on a handle; reach the handles with the keyboard. The step is the Series' last decimal place, ten steps with Shift: 0.001 on the EIA Questions, 0.1 on the unemployment-rate metros (Question 5: median 2.9 → 3.0, then `Shift+ArrowDown` on the low handle 2.9 → 1.9). After `fq-click` on Question 1: `hb click-on '[data-pr=field-low]'`, `hb key Shift+Tab` → `hb count '[data-pr=median-handle]:focus'` = `1`; `hb key ArrowUp` → median +0.001 (5.659 → 5.66) with the idle range following. `hb key Shift+Tab` focuses `high-handle`; `ArrowUp` opens it to median + 0.001. `hb key Shift+Tab` focuses `low-handle`; `ArrowDown` moves only Low, to median − 0.001 (5.659; the median stays 5.66), `Shift+ArrowDown` → Low another 0.010 down (5.649), and `[data-pr=field-low]` shows the same value. `hb key ArrowRight` with a handle focused moves to the next Question.
- **Proof.** The shot after each action (`shots/NNN.png`) shows the handles and fields; `journey-save10.sh` drafts all 10 (Q1 by `fq-click`, Q2–10 by `fq-type`).

## Gotchas

- `hb fill-in` selects the field's text and types over it, as a person does. Emptying the Median field clears the whole Draft, range included, so a recipe that deletes first loses Low and High.
- While a value is typed character by character the intermediate numbers apply (e.g. median `5` before `5.25`), and the range follows a median that crosses an end. Type the median before the range.
- A field keeps the typed text while focused and shows the rounded value after blur (`4.0645` vs `4.064`).
- The first-visit strip and the `click: median · drag: 80% range` coach mark sit above the chart; `click-on` refuses if one covers its target. They did not cover the slot centre or the fields at 1280×800.
- The save bar sits at the sheet's foot on every Question (`N drafts on this device · not saved yet` signed out) and the body scrolls above it; `click-on` scrolls its target into view first.
- A pixel `drag` on the chart is the one coordinate-based recipe: always aim it from `hb box`, never fixed numbers.
- The first-visit strip also holds a `Rules ›` link (`[data-pr=strip-rules]`, `href` `#turn=rules`); `hb click-on` on it opens Rules. Like the rest of the strip it is gone once the visitor has interacted in that browser (a slot click, say); a `/t/…` landing shows the strip only in a fresh browser.
