CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  occurred_at TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  interaction_id TEXT,
  actor_user_id TEXT,
  target_user_id TEXT,
  team_id TEXT,
  action TEXT NOT NULL,
  origin TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('success', 'denied', 'failure', 'info')),
  reason TEXT,
  metadata TEXT NOT NULL CHECK (json_valid(metadata)),
  UNIQUE (guild_id, interaction_id, action)
) STRICT;
