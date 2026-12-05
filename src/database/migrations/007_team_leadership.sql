ALTER TABLE teams ADD COLUMN leadership_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE team_participation_operations ADD COLUMN actor_id TEXT;
ALTER TABLE team_participation_operations ADD COLUMN removal_reason TEXT;
