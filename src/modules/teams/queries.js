import { Routes } from 'discord.js';
import { createTeamCooldowns } from './cooldowns.js';

const pageSize = 5;

export function createTeamQueries(database, { rest, guildId }) {
  const cooldowns = createTeamCooldowns(database);
  const membership = database.prepare(`
    SELECT t.* FROM team_members m JOIN teams t ON t.id = m.team_id AND t.guild_id = m.guild_id
    WHERE m.guild_id = ? AND m.user_id = ?
  `);
  const members = database.prepare(`
    SELECT user_id FROM team_members WHERE guild_id = ? AND team_id = ? ORDER BY joined_at, user_id
  `);
  const channels = database.prepare('SELECT channel_id, purpose FROM team_channels WHERE team_id = ?');
  const roles = database.prepare('SELECT role_id FROM team_recruitment_roles WHERE team_id = ? ORDER BY role_id');
  const pending = database.prepare('SELECT 1 FROM team_participation_operations WHERE guild_id = ? AND user_id = ?');
  const deletion = database.prepare('SELECT 1 FROM team_deletions WHERE team_id = ?');
  const renaming = database.prepare('SELECT 1 FROM team_renames WHERE team_id = ?');
  const teamPending = database.prepare('SELECT 1 FROM team_participation_operations WHERE guild_id = ? AND team_id = ?');
  const browse = database.prepare(`
    WITH active AS (SELECT id, name, description, recruitment, capacity FROM teams WHERE guild_id = ? AND state = 'active' AND leadership_review_at IS NULL),
    totals AS (SELECT COUNT(*) AS total FROM active)
    SELECT active.*, total, (SELECT COUNT(*) FROM team_members WHERE guild_id = ? AND team_id = active.id) AS occupied,
      (SELECT COUNT(*) FROM team_participation_operations WHERE guild_id = ? AND team_id = active.id AND kind = 'join') AS reserved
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

  async function availableChannels(teamId, categoryId) {
    const channelRows = channels.all(teamId);
    if (!channelRows.length) return [];
    const available = await rest.get(Routes.guildChannels(guildId), { signal: AbortSignal.timeout(5_000) });
    const channelIds = new Set(available.filter((channel) => channel.parent_id === categoryId &&
      (!channel.guild_id || channel.guild_id === guildId)).map(({ id }) => id));
    return channelRows.filter(({ channel_id }) => channelIds.has(channel_id));
  }

  return {
    async mine(userId) {
      const row = membership.get(guildId, userId);
      if (!row) return { state: 'none' };
      if (row.state !== 'active') {
        if (renaming.get(row.id)) return { state: 'renaming' };
        return { state: deletion.get(row.id) ? 'deleting' : row.state };
      }
      const memberIds = members.all(guildId, row.id).map(({ user_id }) => user_id);
      const participationPending = Boolean(pending.get(guildId, userId));
      const [withRecruitment, visibleChannels] = await Promise.all([
        withRoles([row]),
        availableChannels(row.id, row.category_id),
      ]);
      return { ...withRecruitment[0], memberIds, channels: visibleChannels, participationPending,
        deletionBlocked: Boolean(teamPending.get(guildId, row.id)) };
    },

    async browse(requestedPage = 0, userId) {
      const rows = browse.all(guildId, guildId, guildId, pageSize, requestedPage, pageSize, pageSize);
      const total = rows[0]?.total ?? 0;
      const pages = Math.max(1, Math.ceil(total / pageSize));
      const viewer = userId ? {
        member: Boolean(membership.get(guildId, userId)),
        pending: Boolean(pending.get(guildId, userId)),
        cooldown: cooldowns.active(guildId, userId),
      } : undefined;
      return { teams: await withRoles(rows), total, pages, page: Math.min(requestedPage, pages - 1), viewer };
    },

    availableChannels,
  };
}
