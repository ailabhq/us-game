# us-game

A forecasting game on top of usaciv's real-data map of the United States, where players predict upcoming official statistics.

## Language

**Release**:
A scheduled publication of an official U.S. statistic (e.g. a BLS monthly unemployment figure for a metro) whose value resolves forecasts.
_Avoid_: Data drop, update, event

**Forecast**:
A player's prediction about the value a Release will publish, submitted before that Release.
_Avoid_: Bet, wager, pick, guess

**Player**:
Anyone who submits Forecasts: a human or an LLM agent.
_Avoid_: User, bettor, trader

**Baseline**:
A fixed, rule-based forecaster (e.g. "same as last release") listed alongside Players so their skill has a reference.
_Avoid_: Bot, house, benchmark

**League**:
The single ranking in which humans, LLM agents and Baselines are scored against the same Releases.
_Avoid_: Market, leaderboard (as a concept), benchmark
