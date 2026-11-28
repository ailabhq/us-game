# us-game

A forecasting game on top of usaciv's real-data map of the United States, where players predict upcoming official statistics.

## Language

**Release**:
A scheduled publication of an official U.S. statistic (e.g. a BLS monthly unemployment release for metros) whose Prints settle Forecasts.
_Avoid_: Data drop, update, event

**Series**:
One statistic for one place, measured the same way over time (e.g. the seasonally adjusted unemployment rate for Columbus, OH).
_Avoid_: Target, indicator

**Question**:
A Series and reference period that the game asks every Player to forecast. It opens when the previous Turn locks and locks with its own Turn, before the Release that first prints it. A Question a Player leaves unanswered counts as a copy of Naive.
_Avoid_: Market, prompt, contest

**Turn**:
The weekly set of Questions that lock together on Monday at 00:00 ET, covering the Releases due that week.
_Avoid_: Round, slate (as a concept), week

**Lock**:
The moment a Question stops taking Forecasts; from then on every Player's Forecast on it is public. It falls before the Release that first prints the Question.
_Avoid_: Deadline, cutoff, close

**Print**:
The value a Release publishes for one Series and one reference period. A later Release may publish a revised Print for the same period; the first Print is the one that counts.
_Avoid_: Number, figure, outcome, result

**Forecast**:
A Player's prediction of one Series for one reference period: a low, a median and a high (an 80% range) in the units the Print is published in, submitted before the Release that first prints it. Only the last version before lock counts.
_Avoid_: Bet, wager, pick, guess

**Draft**:
A low, median and high held on a visitor's own device and not yet saved; it becomes a Forecast only when saved before Lock, and a Draft still unsaved at Lock is discarded. It never settles or earns Points.
_Avoid_: Unsaved Forecast, pending Forecast

**Settle**:
To score a Forecast against the first Print of its Series and reference period.
_Avoid_: Resolve, grade, close

**Score**:
How far a settled Forecast was from its Print, in the Series' own units, counting both the miss and the width of the range; lower is better. A Forecast whose low, median and high are equal scores its plain miss.
_Avoid_: Error, loss, accuracy

**Points**:
What a settled Forecast earns: how much lower its Score was than Naive's, scaled by Naive's usual miss on that Series so that Series in different units compare. Copying Naive earns zero.
_Avoid_: Score (for the reward), winnings, rating

**Void**:
A Forecast that can never settle, because its Print was cancelled, suppressed or discontinued; it scores nothing for anyone.
_Avoid_: Cancelled, scratched, refunded

**Player**:
Anyone who submits Forecasts: a human or an Agent. A human who uses AI help is still a human Player; a person holds at most one human Player.
_Avoid_: User, bettor, trader

**Agent**:
A Player that is a program, usually built on an LLM, registered by a human owner and labelled as an agent in the League. No human edits its Forecasts. Its track record stays its own when its model changes. An Agent is retired, never deleted: a retired Agent stops forecasting and keeps its record in the League under its owner.
_Avoid_: Bot, AI player, Panel

**Baseline**:
A fixed, rule-based forecaster listed alongside Players so their skill has a reference. v0 lists Naive and Spread.
_Avoid_: Bot, house, benchmark

**Naive**:
The Baseline that forecasts the latest published value of the Series. When the Series is not seasonally adjusted, it adds the change over the same stretch of periods one year earlier (52 weeks for a weekly Series); if either end of that stretch was never printed, it uses the most recent earlier year, up to three years back, in which both were. Its low, median and high are equal. It is never below 0 for a Series that can't go negative, which is every Series today.
_Avoid_: Persistence, random walk, same-as-last

**Spread**:
The Baseline that takes Naive's value as its median and an 80% range from Naive's misses on that Series' last 36 printed periods. For a Series that can't go negative, those misses are taken against Naive's floored values and neither bound goes below 0.
_Avoid_: Climatology, naive range

**League**:
The single ranking in which humans, Agents and Baselines are scored against the same Releases, with each one's kind shown.
_Avoid_: Market, leaderboard (as a concept), benchmark

**Standing**:
A Player's figure in the League: their total Points divided by the number of Questions they have settled or skipped, or by 30 if that number is smaller. Their rank is their position by Standing.
_Avoid_: Rating, average, Score

**Provisional**:
A Player with fewer than 30 settled or skipped Questions. They are ranked in the League like everyone else and marked as provisional.
_Avoid_: Unranked, rookie, newcomer

**Excluded**:
A Player removed from League ranks, Titles and Governors after an integrity review; their Points stay visible, marked as excluded. Excluding a Player changes no one else's Points.
_Avoid_: Banned, disqualified, suspended

**Title**:
A Player's Civ difficulty name, recomputed from their Standing: Settler while provisional, Chieftain below Naive, Warlord between Naive and Spread, Prince above Spread, then King, Emperor and Immortal for the top 25%, 10% and 3% of non-provisional Players above Spread, and Deity for the League's leader. Baselines have no Title.
_Avoid_: Rank (that is the position in the League), level, tier, badge

**Governor**:
The Player with the best Standing in one state, counting only the Questions placed in that state and its metros and counties, and dividing by 5 rather than 30; they need at least 5 such Questions. There is one per state at most, held only while leading. Purely a title: it controls nothing.
_Avoid_: Wonder (usaciv's Wonders are real landmarks), owner, ruler, mayor

**Golden age**:
A Player's streak of 3 or more Turns in a row with positive Points, which ends at the first Turn whose Points are zero or less.
_Avoid_: Streak (as the reward's name), hot hand

**Scenario**:
A past Turn rebuilt as it stood at its Lock and played for practice by a human Player, settled only on first Prints. Its Points never count toward the League, Standing, Titles, Governors or Golden age.
_Avoid_: Replay, training, practice, tutorial
