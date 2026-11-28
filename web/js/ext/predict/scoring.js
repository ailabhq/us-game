// Score and Points for a Scenario, a port of game/scoring.py (ticket #5). Only Scenarios use it: a live Turn is settled
// by the pipeline, never in the browser. tests/fixtures/game/scoring_cases.json holds the cases both languages pass.

/** A Forecast {low, median, high}. Refuses what game.model.Forecast refuses: a range that is not ordered, or not finite. */
export function forecast(low, median, high) {
  if (![low, median, high].every(Number.isFinite) || !(low <= median && median <= high)) {
    throw new Error(`a Forecast needs low <= median <= high, got ${low}, ${median}, ${high}`);
  }
  return { low, median, high };
}

export const pointForecast = (value) => forecast(value, value, value);

/** The Score of a Forecast against the Print `y`: the weighted interval score. Lower is better. */
export function wis(f, y) {
  return (2 / 3) * (0.5 * Math.abs(y - f.median) + 0.1 * (f.high - f.low) + Math.max(f.low - y, 0) + Math.max(y - f.high, 0));
}

export const points = (scoreNaive, scorePlayer, scale) => (100 * (scoreNaive - scorePlayer)) / scale;

/** Score `f` against the Print `y`, where null means the Print is Void. Returns {score, scoreNaive, points}. */
export function settle(f, naive, y, scale) {
  if (y === null) return { score: null, scoreNaive: null, points: 0 };
  const score = wis(f, y);
  const scoreNaive = wis(naive, y);
  return { score, scoreNaive, points: points(scoreNaive, score, scale) };
}
