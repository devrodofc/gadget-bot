CREATE TABLE team_panels (
  guild_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE team_panel_publications (
  guild_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  started_at TEXT NOT NULL
) STRICT;
