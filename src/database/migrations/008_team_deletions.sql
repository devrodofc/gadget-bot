CREATE TABLE team_deletions (
  team_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('leader', 'admin')),
  motive TEXT,
  state TEXT NOT NULL CHECK (state IN ('running', 'needs_review')),
  started_at TEXT NOT NULL,
  CHECK (mode <> 'admin' OR motive IS NOT NULL),
  FOREIGN KEY (team_id, guild_id) REFERENCES teams (id, guild_id)
) STRICT;

CREATE TABLE team_deletion_resources (
  team_id TEXT NOT NULL REFERENCES team_deletions (team_id) ON DELETE CASCADE,
  resource_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('general', 'media', 'planning', 'voice', 'category', 'role')),
  removed_at TEXT,
  PRIMARY KEY (team_id, kind),
  UNIQUE (team_id, resource_id)
) STRICT;
