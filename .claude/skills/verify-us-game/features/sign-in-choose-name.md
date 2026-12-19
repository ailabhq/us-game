# Sign in and choose a name

A visitor signs in with GitHub from the Turn sheet and, on a first sign-in, picks the display name the League shows, which makes them a human Player. A returning Player lands back on Review signed in. GitHub can refuse (cancelled consent), the callback can fail (state mismatch, a callback without a code), and the game can refuse (account younger than 90 days, a deleted account); each ends on a refusal screen that keeps the Drafts on the device.

## Sub-features

- `si-github` "Sign in with GitHub to save" goes through `/auth/github`, GitHub's consent page and back to Review.
- `si-first-name` a first sign-in opens the name form, prefilled with the GitHub profile name; submitting makes a human Player.
- `si-name-refused` a reserved name ("Naive", "Spread", "polloi ensemble", or any name starting "Deleted player", ignoring case) or a taken one answers inline on the form and creates nothing; so does a blank name (`A name needs 1 to 40 characters, with no invisible or control characters.`).
- `si-finish-later` a signed-in visitor without a Player who left the form for a Question sees `Choose your name` in the save bar and on the account line.
- `si-returning` an existing Player's sign-in lands on Review as "Signed in as <name>" with their saved Forecasts.
- `si-denied` Cancel on GitHub's consent page → refusal `access_denied`.
- `si-callback-failed` a callback the Worker cannot finish → refusal `state_mismatch` or `bad_callback` ("The GitHub sign-in did not finish.").
- `si-too-new` a GitHub account younger than 90 days → refusal `account_too_new` with the join date and the Warm-up link.
- `si-deleted` a GitHub account whose Player was deleted → refusal `account_deleted`.
- `si-session-ended` a call answered `no_session` offers `Sign in with GitHub again` and the sign-in returns to the sheet.

## How to get to it (user POV)

- The save bar at the sheet's foot, on any Question and on Review → `Sign in with GitHub to save` (`[data-pr=signin]`) while signed out.
- The account line → `Sign in with GitHub to save` (`[data-pr=account-signin]`) while signed out; `Choose your name` (`[data-pr=account-name]`) when signed in without a Player.
- `Sign in with GitHub again` (`[data-pr=signin]` inside an error line) after a call answered `no_session`: on the sign-up form (`signup-error`), My Agents (`agents-error`), Delete account (`delete-error`) and Withdraw (`withdraw-error`). A Save answered `no_session` instead marks its rows `· not saved: Your session ended. Sign in with GitHub again.` (plain text) and turns the save bar back into `Sign in with GitHub to save`.
- Every entry returns to `#turn=review` on this page.

## Driving it with hb

Preconditions:

- Lane healthy; `browser.sh <lane> start <run>` with the persona under test: `--gh-id N --gh-name "Full Name"` (default fresh id, "Ada Lovelace", created 2016-03-01). `--gh-created 2026-11-20T00:00:00Z` for `si-too-new`. Reuse a `--gh-id` from an earlier run in the same lane for `si-returning`.

- **Open Review.** `hb goto /`, `hb wait-for '#pr-chip' 30`, `hb click-on '[data-pr=dot-review]'`. `hb read '[data-pr=signin]'` → `Sign in with GitHub to save`; its `href` starts `/auth/github?return=`.
- **To GitHub (`si-github`).** `hb click-on '[data-pr=signin]'`, `hb wait-for '#ok' 30`. `hb url` starts `https://github.com/login/oauth/authorize?client_id=dev-client-id&redirect_uri=http%3A%2F%2F127.0.0.1%3A<port>%2Fauth%2Fgithub%2Fcallback&state=…`: the Worker's real redirect, rendered by the local stub.
- **Authorize.** `hb click-on '#ok'`. First sign-in: `hb wait-for '[data-pr=signup]' 30`; `hb read '[data-pr=signup-name]' value` → the `--gh-name`; `hb read '[data-pr=account]'` → `Signed in with GitHub` (no action while the form is open); the submit reads `Register and continue`.
- **Name refused (`si-name-refused`).** `hb fill-in '[data-pr=signup-name]' "Naive"`, `hb click-on '[data-pr=signup-submit]'` → `hb read '[data-pr=signup-error]'` = `That name is reserved. Pick another.`; the same for `polloi ensemble`, `spread` and `Deleted Player 7` (the Worker reserves `Naive`, `Spread`, `polloi ensemble` and every name starting `deleted player`, `players.js:34`). A name another Player holds → `That name is taken. Names are unique, ignoring case.` Three spaces → `A name needs 1 to 40 characters, with no invisible or control characters.` The field holds at most 40 characters: `hb fill-in` of 41 `x` keeps 40 and the submit registers that name, so a 41-character refusal is not reachable from the form (observed 2026-12-18; it created a Player).
- **Choose the name (`si-first-name`).** `hb fill-in '[data-pr=signup-name]' "<unique name>"`, `hb click-on '[data-pr=signup-submit]'`. `hb read '[data-pr=account]'` → `Signed in as <name>`; `hb count '[data-pr=account-open]:visible'` → `1`. D1: `$S/d1.sh <lane> "SELECT kind, display_name FROM players WHERE display_name = '<name>'"` → one `human` row.
- **Finish later (`si-finish-later`).** After Authorize, instead of submitting: `hb click-on '[data-pr=dot][data-i="0"]'` → `hb read '[data-pr=account]'` = `Signed in with GitHub · Choose your name`, and `hb read '[data-pr=finish-signup]'` (the save bar) = `Choose your name`; `hb click-on '[data-pr=finish-signup]'` brings back `[data-pr=signup]`, and so does `[data-pr=account-name]` from a Question. Close (`[data-pr=close]`) then the chip does not leave the form: the sheet reopens on it.
- **Returning (`si-returning`).** New browser with the same `--gh-id`: `hb goto '/#turn=review'`, sign in as above. No form: `[data-pr=review]` shows with `Signed in as <name>` and the saved rows (`Saved median … · vN · receipt …`).
- **Denied (`si-denied`).** On the consent page `hb click-on '#cancel'` → `hb wait-for '[data-pr=refusal]' 20`; `hb read '[data-pr=refusal]' data-reason` = `access_denied`; text `You cancelled the GitHub sign-in.` then `Nothing was saved. You can sign in again from Review.` (separate lines); no `[data-pr=warmup-play]`; account line still `Not signed in · Sign in with GitHub to save`.
- **Callback failed (`si-callback-failed`).** `hb goto '/auth/github/callback?error=access_denied&state=bogus'` → `data-reason` = `state_mismatch`. From the consent page, take its `state` (`hb url`, query key `state`, URL-encode it) and `hb goto "/auth/github/callback?state=$st"` (no `code`) → `bad_callback`. Both read `The GitHub sign-in did not finish.` `Nothing was saved.` with the Warm-up button.
- **Too new (`si-too-new`).** With `--gh-created 2026-11-20T00:00:00Z`, Authorize → `data-reason` = `account_too_new`; text `Your GitHub account can join on 18 Feb 2027.`, the Drafts listed `· not saved`; `hb wait-for '[data-pr=warmup-play]' 10` (it arrives after the Scenario index loads), then its count is `1`. D1 holds no `sessions` row for it.
- **Deleted (`si-deleted`, destructive: its own fresh `--gh-id`, last).** First sign-in and name, then `hb click-on '[data-pr=account-open]'`, `[data-pr=menu-delete]`, `[data-pr=delete-confirm]` → `[data-pr=deleted]` `Your account is deleted …`; `[data-pr=deleted-back]`, sign in again → `data-reason` = `account_deleted`, `This GitHub account was deleted from the game.`
- **Session ended (`si-session-ended`).** End the session behind the page's back, the way it expires: `(cd worker && npx wrangler d1 execute DB --local --persist-to /tmp/verify-us-game/<lane>/state --command "DELETE FROM sessions WHERE github_id = $GH_ID")` (`GH_ID` from `hb.env`; the running Worker sees it at once). Then act on each entry: submit the name form; Withdraw a saved Question (`[data-pr=withdraw-error]` = `Not withdrawn. Your session ended. Sign in with GitHub again.`); open My Agents; confirm Delete account; Save a Draft. Each offers the link (scope it, e.g. `[data-pr=withdraw-error] [data-pr=signin]`, because the save bar's `[data-pr=signin]` shows too), and `#ok` lands back signed in.
- **Proof.** `hb shot <name>` at each end state; `journey-save10.sh` covers `si-github` + `si-first-name` with D1.

## Gotchas

- Only GitHub is stubbed. `#ok` calls `/auth/dev?github_id=…&created_at=…&name=…&return=<from state>`, which runs the Worker's `signIn()`, the code the real callback runs after its token exchange. The token exchange and `api.github.com/user` are not exercised; say so in reports.
- After Authorize or Cancel on a first sign-in or a refusal, the URL keeps only `#at=…` (the sheet takes `turn=review` and the query keys off); a returning Player lands on Review with `#turn=review`. Do not assert on the hash.
- Between the GitHub return and the sheet, the splash reads `Finishing sign-in…`; `hb wait-for` on the expected handle covers it.
- Display names are unique per lane; a reused name answers `name_taken`. The `--gh-id` decides first vs returning sign-in.
- `--gh-name`/`--gh-login` may not contain a single quote (browser.sh refuses).
- The account-age check reads the pinned clock: "too new" is relative to 2026-11-27, not today.
- The first-sign-in form carries a `Read the Rules` link (`[data-pr=signup-rules]`, under the name field); `hb click-on` on it opens Rules (`turn=rules`, `[data-pr=rules]` visible). Observed 2026-12-08.
