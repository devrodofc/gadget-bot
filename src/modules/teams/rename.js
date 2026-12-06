import { ChannelType, PermissionFlagsBits, PermissionsBitField, Routes } from 'discord.js';
import { immediateTransaction } from '../../database/transaction.js';
import { isSnowflake } from '../../config/env.js';
import { logger } from '../../services/logger.js';
import { assignedRoles, compareRoles, hasExactOverwrites, overwrites } from './creation.js';
import { eligibleRecruitmentRoles, teamCategoryName } from './creation-rules.js';

export const renameMessages = {
  rename_review: 'A renomeação aguarda revisão administrativa. A equipe continua reservada.',
  rename_unavailable: 'Não há uma renomeação disponível para retomar.',
  rename_resources: 'Os recursos ou as permissões da equipe precisam de revisão administrativa.',
};

export function createTeamRename(db, { guildId, writer, botUserId, protectedChannelIds = [], recruitmentRoleIds = [] }) {
  const reserve = db.prepare(`INSERT INTO team_renames (
    team_id, guild_id, actor_id, interaction_id, channel_id, role_id, category_id,
    new_name, normalized_name, description, recruitment, role_ids, state, started_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)`);
  const get = db.prepare('SELECT * FROM team_renames WHERE guild_id = ? AND team_id = ?');
  const review = db.prepare("UPDATE team_renames SET state = 'needs_review' WHERE team_id = ?");
  const resume = db.prepare("UPDATE team_renames SET state = 'running' WHERE guild_id = ? AND team_id = ? AND state = 'needs_review'");
  const confirmRole = db.prepare('UPDATE team_renames SET role_confirmed_at = ? WHERE team_id = ?');
  const confirmCategory = db.prepare('UPDATE team_renames SET category_confirmed_at = ? WHERE team_id = ?');
  const clear = db.prepare('DELETE FROM team_renames WHERE team_id = ?');
  const teamById = db.prepare('SELECT * FROM teams WHERE guild_id = ? AND id = ?');
  const lock = db.prepare("UPDATE teams SET state = 'needs_review' WHERE id = ?");
  const unlock = db.prepare("UPDATE teams SET state = 'active' WHERE id = ?");
  const published = db.prepare('SELECT channel_id FROM team_panels WHERE guild_id = ?');
  const sharedRole = db.prepare('SELECT 1 FROM team_recruitment_roles WHERE role_id = ?');
  const usedChannel = db.prepare('SELECT 1 FROM team_channels WHERE channel_id = ?');
  const nameTaken = db.prepare(`
    SELECT 1 FROM teams WHERE guild_id = ? AND normalized_name = ? AND id <> ?
    UNION ALL SELECT 1 FROM team_renames WHERE guild_id = ? AND normalized_name = ? AND team_id <> ?
  `);
  const options = () => ({ signal: AbortSignal.timeout(8_000) });

  async function apply(team, finalize, audit, recovered = false) {
    const row = get.get(guildId, team.id);
    const source = { interactionId: row.interaction_id, channelId: row.channel_id, actorUserId: row.actor_id };
    const bot = botUserId?.();
    const draft = { name: row.new_name, normalizedName: row.normalized_name, description: row.description,
      recruitment: row.recruitment, roleIds: JSON.parse(row.role_ids) };
    let reason = 'rename_resources';
    try {
      if (team.state !== 'needs_review' || row.actor_id !== team.leader_id ||
          row.role_id !== team.role_id || row.category_id !== team.category_id ||
          ![bot, row.role_id, row.category_id].every(isSnowflake) ||
          new Set([bot, guildId, row.role_id, row.category_id]).size !== 4 ||
          recruitmentRoleIds.includes(row.role_id) || sharedRole.get(row.role_id) ||
          protectedChannelIds.includes(row.category_id) || published.get(guildId)?.channel_id === row.category_id ||
          usedChannel.get(row.category_id)) throw new Error();
      const categoryRoute = Routes.channel(row.category_id);
      const roleRoute = Routes.guildRole(guildId, row.role_id);
      const [roles, member, category] = await Promise.all([
        writer.get(Routes.guildRoles(guildId), options()),
        writer.get(Routes.guildMember(guildId, bot), options()),
        writer.get(categoryRoute, options()),
      ]);
      const available = new Set(eligibleRecruitmentRoles(roles, recruitmentRoleIds, guildId).map(({ id }) => id));
      if (draft.roleIds.some((id) => !available.has(id))) throw new Error();
      const role = roles.find(({ id }) => id === row.role_id);
      const botRoles = member?.user?.id === bot ? assignedRoles(roles, member, guildId) : [];
      const permissions = new PermissionsBitField(botRoles.map((entry) => BigInt(entry.permissions)));
      const oldCategory = teamCategoryName(team.name);
      const newCategory = teamCategoryName(draft.name);
      const validRole = (entry) => entry?.id === row.role_id && entry.permissions === '0' &&
        entry.managed === false && entry.mentionable === false &&
        botRoles.some((candidate) => candidate.id !== guildId && compareRoles(candidate, entry) > 0);
      const validCategory = (entry) => entry?.id === row.category_id && entry.guild_id === guildId &&
        entry.type === ChannelType.GuildCategory && entry.parent_id == null &&
        hasExactOverwrites(entry, overwrites(guildId, row.role_id, bot));
      if (!permissions.has([PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageChannels]) ||
          botRoles.some(({ id }) => id === row.role_id) ||
          !validRole(role) || ![row.role_confirmed_at ? draft.name : team.name, draft.name].includes(role.name) ||
          !validCategory(category) || ![row.category_confirmed_at ? newCategory : oldCategory, newCategory].includes(category.name)) {
        throw new Error();
      }

      reason = 'rename_review';
      const patch = (route, name) => writer.patch(route, {
        ...options(), body: { name }, reason: `GADGET • Renomeação da equipe ${team.id}`,
      });
      if (role.name !== draft.name) {
        const updated = await patch(roleRoute, draft.name);
        if (!validRole(updated) || updated.name !== draft.name) throw new Error();
      }
      confirmRole.run(new Date().toISOString(), team.id);
      const latestCategory = await writer.get(categoryRoute, options());
      if (!validCategory(latestCategory) ||
          ![row.category_confirmed_at ? newCategory : oldCategory, newCategory].includes(latestCategory.name)) {
        reason = 'rename_resources';
        throw new Error();
      }
      if (latestCategory.name !== newCategory) {
        const updated = await patch(categoryRoute, newCategory);
        if (!validCategory(updated) || updated.name !== newCategory) throw new Error();
      }
      confirmCategory.run(new Date().toISOString(), team.id);
      const result = { team, oldName: team.name, newName: draft.name, recruitment: draft.recruitment, source, recovered };
      finalize(team, draft, result);
      return result;
    } catch {
      const failure = { team, reason, result: 'failure' };
      try {
        immediateTransaction(db, () => {
          review.run(team.id);
          audit?.persist(failure, source.interactionId);
        });
      } catch { logger.error('Falha ao encaminhar a renomeação para revisão.'); }
      return failure;
    }
  }

  return {
    conflict: (team, name) => nameTaken.get(guildId, name, team.id, guildId, name, team.id),
    reserve(team, draft, source) {
      if (![source?.interactionId, source?.channelId].every(isSnowflake)) return false;
      reserve.run(team.id, guildId, team.leader_id, source.interactionId, source.channelId,
        team.role_id, team.category_id, draft.name, draft.normalizedName, draft.description,
        draft.recruitment, JSON.stringify(draft.roleIds), new Date().toISOString());
      lock.run(team.id);
      return true;
    },
    apply,
    claim(teamId) {
      if (resume.run(guildId, teamId).changes !== 1) return null;
      return teamById.get(guildId, teamId);
    },
    complete(teamId) {
      clear.run(teamId);
      unlock.run(teamId);
    },
  };
}

export function renameAuditEvent(guildId, operation) {
  return {
    guildId, ...operation.source, teamId: operation.team.id, origin: 'modal',
    action: 'team.manage.rename', result: 'success',
    metadata: { oldName: operation.oldName, newName: operation.newName,
      recruitment: operation.recruitment, recovered: operation.recovered },
  };
}
