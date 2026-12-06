ALTER TABLE teams ADD COLUMN management_version INTEGER NOT NULL DEFAULT 0;

CREATE TABLE team_renames (
  team_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  interaction_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  new_name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  description TEXT,
  recruitment TEXT NOT NULL CHECK (recruitment IN ('open', 'closed')),
  role_ids TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running', 'needs_review')),
  role_confirmed_at TEXT,
  category_confirmed_at TEXT,
  started_at TEXT NOT NULL,
  UNIQUE (guild_id, normalized_name),
  FOREIGN KEY (team_id, guild_id) REFERENCES teams (id, guild_id)
) STRICT;
