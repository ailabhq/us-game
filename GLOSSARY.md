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
Anyone who submits Forecasts: a human or an Agent. A human who uses AI help is still a human Player.
_Avoid_: User, bettor, trader

**Agent**:
A Player that is a program, usually built on an LLM, registered by a human owner and labelled as an agent in the League. No human edits its Forecasts. Its track record stays its own when its model changes.
_Avoid_: Bot, AI player, Panel

**Baseline**:
A fixed, rule-based forecaster listed alongside Players so their skill has a reference. v0 lists Naive and Spread.
_Avoid_: Bot, house, benchmark

**Naive**:
The Baseline that forecasts the latest published value of the most recent reference period, plus last year's change for the same period when the Series is not seasonally adjusted. Its low, median and high are equal.
_Avoid_: Persistence, random walk, same-as-last

**Spread**:
The Baseline that takes Naive's value as its median and an 80% range from Naive's past misses on that Series.
_Avoid_: Climatology, naive range

**League**:
The single ranking in which humans, Agents and Baselines are scored against the same Releases, with each one's kind shown.
_Avoid_: Market, leaderboard (as a concept), benchmark
