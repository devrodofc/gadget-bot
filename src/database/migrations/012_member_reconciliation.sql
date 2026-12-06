ALTER TABLE teams ADD COLUMN leadership_review_at TEXT;
ALTER TABLE teams ADD COLUMN leadership_notice_pending INTEGER NOT NULL DEFAULT 0
  CHECK (leadership_notice_pending IN (0, 1));

CREATE TABLE team_member_departures (
  guild_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  binding TEXT NOT NULL,
  PRIMARY KEY (guild_id, team_id, user_id, binding),
  FOREIGN KEY (team_id, guild_id) REFERENCES teams (id, guild_id) ON DELETE CASCADE
) STRICT;

ALTER TABLE audit_logs ADD COLUMN automatic_key TEXT;
CREATE UNIQUE INDEX audit_automatic_event ON audit_logs (guild_id, automatic_key, action)
  WHERE automatic_key IS NOT NULL;
CREATE INDEX audit_automatic_pending ON audit_logs (guild_id) WHERE automatic_key IS NOT NULL AND publication_pending = 1;
