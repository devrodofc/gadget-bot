CREATE TABLE team_invites (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  leader_id TEXT NOT NULL,
  invitee_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('PENDING','ACCEPTED','DECLINED','EXPIRED','CANCELLED')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  responded_at TEXT,
  FOREIGN KEY (team_id, guild_id) REFERENCES teams (id, guild_id) ON DELETE CASCADE
) STRICT;

CREATE UNIQUE INDEX team_invites_pending ON team_invites (guild_id, team_id, invitee_id) WHERE state = 'PENDING';
CREATE INDEX team_invites_recipient ON team_invites (guild_id, invitee_id, state, expires_at);

ALTER TABLE team_participation_operations ADD COLUMN invite_id TEXT REFERENCES team_invites (id);
