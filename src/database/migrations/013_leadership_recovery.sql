ALTER TABLE teams ADD COLUMN leadership_review_until TEXT;
ALTER TABLE teams ADD COLUMN leadership_returned_at TEXT;
ALTER TABLE teams ADD COLUMN leadership_abandoned INTEGER NOT NULL DEFAULT 0 CHECK (leadership_abandoned IN (0, 1));
ALTER TABLE team_member_departures ADD COLUMN departed_at TEXT;
ALTER TABLE team_member_departures ADD COLUMN leader_alone INTEGER NOT NULL DEFAULT 0 CHECK (leader_alone IN (0, 1));
ALTER TABLE team_deletions ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0 CHECK (automatic IN (0, 1));

UPDATE teams SET leadership_review_until = strftime('%Y-%m-%dT%H:%M:%fZ', leadership_review_at, '+1 day')
WHERE leadership_review_at IS NOT NULL;

CREATE INDEX teams_leadership_review ON teams (guild_id, leadership_review_until)
WHERE leadership_review_until IS NOT NULL;

CREATE TABLE team_leadership_recoveries (
  team_id TEXT PRIMARY KEY REFERENCES teams (id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('applying', 'needs_review'))
) STRICT;
