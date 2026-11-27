CREATE TABLE players (
  id TEXT NOT NULL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('human', 'agent')),
  display_name TEXT NOT NULL,
  display_key TEXT NOT NULL UNIQUE,
  owner_id TEXT REFERENCES players (id),
  github_id INTEGER UNIQUE,
  operator_run INTEGER NOT NULL DEFAULT 0 CHECK (operator_run IN (0, 1)),
  created_at TEXT NOT NULL,
  retired_at TEXT,
  deleted_at TEXT,
  CHECK (
    (kind = 'human' AND owner_id IS NULL AND retired_at IS NULL)
    OR (kind = 'agent' AND owner_id IS NOT NULL AND github_id IS NULL)
  )
);

CREATE INDEX players_owner ON players (owner_id);

CREATE TABLE sessions (
  token_sha256 TEXT NOT NULL PRIMARY KEY,
  github_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX sessions_github_id ON sessions (github_id);

CREATE TABLE agent_tokens (
  token_sha256 TEXT NOT NULL PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players (id),
  created_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX agent_tokens_player ON agent_tokens (player_id);

CREATE TABLE deleted_github_ids (
  github_id_hash TEXT NOT NULL PRIMARY KEY,
  deleted_at TEXT NOT NULL
);
