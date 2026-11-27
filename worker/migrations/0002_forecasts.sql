CREATE TABLE questions (
  id TEXT NOT NULL PRIMARY KEY,
  turn TEXT NOT NULL,
  lock_at TEXT NOT NULL
);

CREATE INDEX questions_turn ON questions (turn);
CREATE INDEX questions_lock_at ON questions (lock_at);

CREATE TABLE forecast_versions (
  player_id TEXT NOT NULL REFERENCES players (id),
  question_id TEXT NOT NULL REFERENCES questions (id),
  version INTEGER NOT NULL CHECK (version >= 1),
  low REAL,
  median REAL,
  high REAL,
  model TEXT,
  rationale TEXT,
  server_time TEXT NOT NULL,
  receipt TEXT,
  tombstone INTEGER NOT NULL DEFAULT 0 CHECK (tombstone IN (0, 1)),
  PRIMARY KEY (player_id, question_id, version),
  CHECK (
    (tombstone = 0 AND receipt IS NOT NULL
      AND low IS NOT NULL AND median IS NOT NULL AND high IS NOT NULL
      AND low <= median AND median <= high)
    OR (tombstone = 1 AND low IS NULL AND median IS NULL AND high IS NULL)
  )
);

CREATE INDEX forecast_versions_question ON forecast_versions (question_id);

CREATE TABLE lock_stamps (
  lock_at TEXT NOT NULL PRIMARY KEY,
  digest TEXT NOT NULL,
  pending_ots BLOB NOT NULL,
  stamped_at TEXT NOT NULL
);
