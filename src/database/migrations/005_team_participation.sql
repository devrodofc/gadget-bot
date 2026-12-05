CREATE TABLE team_cooldowns (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY (guild_id, user_id),
  CHECK (expires_at > started_at)
) STRICT;

CREATE TABLE team_participation_operations (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('join', 'leave')),
  state TEXT NOT NULL CHECK (state IN ('applying', 'needs_review')),
  started_at TEXT NOT NULL,
  discord_confirmed_at TEXT,
  UNIQUE (guild_id, user_id),
  FOREIGN KEY (team_id, guild_id) REFERENCES teams (id, guild_id)
) STRICT;

CREATE INDEX participation_reserved_seats ON team_participation_operations (guild_id, team_id) WHERE kind = 'join';
