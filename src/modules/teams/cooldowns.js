const dayMs = 24 * 60 * 60 * 1000;

export const cooldownLabels = { voluntary_leave: 'Saída voluntária da equipe', expelled: 'Expulsão da equipe' };

export function createTeamCooldowns(database) {
  const active = database.prepare(`
    SELECT started_at, expires_at, reason FROM team_cooldowns
    WHERE guild_id = ? AND user_id = ? AND expires_at > ?
  `);
  const upsert = database.prepare(`
    INSERT INTO team_cooldowns (guild_id, user_id, started_at, expires_at, reason) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (guild_id, user_id) DO UPDATE SET
      started_at = excluded.started_at, expires_at = excluded.expires_at, reason = excluded.reason
  `);
  return {
    active: (guildId, userId, now = Date.now()) => active.get(guildId, userId, new Date(now).toISOString()),
    apply(guildId, userId, reason, now = Date.now()) {
      const started_at = new Date(now).toISOString();
      const expires_at = new Date(now + dayMs).toISOString();
      upsert.run(guildId, userId, started_at, expires_at, reason);
      return { started_at, expires_at, reason };
    },
  };
}
