CREATE TABLE teams (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  description TEXT,
  leader_id TEXT NOT NULL,
  recruitment TEXT NOT NULL CHECK (recruitment IN ('open', 'closed')),
  capacity INTEGER NOT NULL DEFAULT 6 CHECK (capacity > 0),
  state TEXT NOT NULL CHECK (state IN ('creating', 'active', 'needs_review')),
  creation_stage TEXT NOT NULL,
  role_id TEXT UNIQUE,
  category_id TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, guild_id),
  UNIQUE (guild_id, normalized_name),
  CHECK (state <> 'active' OR (role_id IS NOT NULL AND category_id IS NOT NULL)),
  FOREIGN KEY (id, guild_id, leader_id) REFERENCES team_members (team_id, guild_id, user_id)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE TABLE team_members (
  team_id TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  joined_at TEXT NOT NULL,
  PRIMARY KEY (team_id, guild_id, user_id),
  UNIQUE (guild_id, user_id),
  FOREIGN KEY (team_id, guild_id) REFERENCES teams (id, guild_id) ON DELETE CASCADE
) STRICT;

CREATE TABLE team_channels (
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('general', 'media', 'planning', 'voice')),
  PRIMARY KEY (team_id, purpose)
) STRICT;

CREATE TABLE team_recruitment_roles (
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  role_id TEXT NOT NULL,
  PRIMARY KEY (team_id, role_id)
) STRICT;
