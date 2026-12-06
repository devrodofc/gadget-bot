ALTER TABLE audit_logs ADD COLUMN operation_id TEXT;
ALTER TABLE audit_logs ADD COLUMN publication_pending INTEGER NOT NULL DEFAULT 0 CHECK (publication_pending IN (0, 1));
CREATE INDEX audit_logs_operation ON audit_logs (guild_id, operation_id) WHERE operation_id IS NOT NULL;

CREATE TABLE audit_operation_intents (
  guild_id TEXT NOT NULL,
  interaction_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  actor_user_id TEXT,
  channel_id TEXT,
  target_user_id TEXT,
  team_id TEXT,
  started_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, interaction_id, kind)
) STRICT;
CREATE INDEX audit_intents_operation ON audit_operation_intents (guild_id, operation_id);

ALTER TABLE team_panel_publications ADD COLUMN message_id TEXT;
