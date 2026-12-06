ALTER TABLE team_participation_operations ADD COLUMN admin_motive TEXT;
ALTER TABLE team_participation_operations ADD COLUMN successor_id TEXT;
ALTER TABLE team_participation_operations ADD COLUMN admin_interaction_id TEXT;
ALTER TABLE team_participation_operations ADD COLUMN admin_channel_id TEXT;
CREATE INDEX team_leadership_removal_pending
  ON team_participation_operations (guild_id, team_id) WHERE successor_id IS NOT NULL;
