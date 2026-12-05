import { Routes } from 'discord.js';

const pageSize = 5;

export function createTeamQueries(database, { rest, guildId }) {
  const membership = database.prepare(`
    SELECT t.* FROM team_members m JOIN teams t ON t.id = m.team_id AND t.guild_id = m.guild_id
    WHERE m.guild_id = ? AND m.user_id = ?
  `);
  const members = database.prepare(`
    SELECT user_id FROM team_members WHERE guild_id = ? AND team_id = ? ORDER BY joined_at, user_id
  `);
  const channels = database.prepare('SELECT channel_id, purpose FROM team_channels WHERE team_id = ?');
  const roles = database.prepare('SELECT role_id FROM team_recruitment_roles WHERE team_id = ? ORDER BY role_id');
  const browse = database.prepare(`
    WITH active AS (SELECT id, name, description, recruitment, capacity FROM teams WHERE guild_id = ? AND state = 'active'),
    totals AS (SELECT COUNT(*) AS total FROM active)
    SELECT active.*, total, (SELECT COUNT(*) FROM team_members WHERE guild_id = ? AND team_id = active.id) AS occupied
    FROM active CROSS JOIN totals ORDER BY name COLLATE NOCASE, id LIMIT ?
    OFFSET (SELECT MIN(?, MAX(0, (total - 1) / ?)) * ? FROM totals)
  `);

  async function withRoles(teams) {
    const entries = teams.map((team) => ({ ...team, roleIds: roles.all(team.id).map(({ role_id }) => role_id) }));
    if (!entries.some(({ roleIds }) => roleIds.length)) return entries;
    const available = new Set((await rest.get(Routes.guildRoles(guildId), { signal: AbortSignal.timeout(5_000) }))
      .filter(({ id }) => id !== guildId).map(({ id }) => id));
    return entries.map((team) => ({ ...team, roleIds: team.roleIds.filter((id) => available.has(id)) }));
  }

  return {
    async mine(userId) {
      const row = membership.get(guildId, userId);
      if (!row || row.state !== 'active') return { state: row?.state ?? 'none' };
      const memberIds = members.all(guildId, row.id).map(({ user_id }) => user_id);
      const channelRows = channels.all(row.id);
      const [withRecruitment, available] = await Promise.all([
        withRoles([row]),
        channelRows.length ? rest.get(Routes.guildChannels(guildId), { signal: AbortSignal.timeout(5_000) }) : [],
      ]);
      const channelIds = new Set(available.filter((channel) => channel.parent_id === row.category_id &&
        (!channel.guild_id || channel.guild_id === guildId)).map(({ id }) => id));
      return { ...withRecruitment[0], memberIds, channels: channelRows.filter(({ channel_id }) => channelIds.has(channel_id)) };
    },

    async browse(requestedPage = 0) {
      const rows = browse.all(guildId, guildId, pageSize, requestedPage, pageSize, pageSize);
      const total = rows[0]?.total ?? 0;
      const pages = Math.max(1, Math.ceil(total / pageSize));
      return { teams: await withRoles(rows), total, pages, page: Math.min(requestedPage, pages - 1) };
    },
  };
}
