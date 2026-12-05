import { Routes } from 'discord.js';
import { isSnowflake } from '../../config/env.js';
import { eligibleRecruitmentRoles, validateDraft } from './creation-rules.js';

export const managementPrefix = 'teams:manage:';
export const managementMessages = {
  leadership_changed: 'Somente o líder atual pode realizar esta ação.',
  incompatible_operation: 'Há operações de participação pendentes. Tente novamente após a conclusão.',
  invalid_target: 'Selecione outro integrante da sua equipe.',
  invalid_motive: 'Informe um motivo de até 250 caracteres.',
  invalid_status: 'Selecione Aberto ou Fechado.',
  stale_management: 'Esta solicitação expirou, foi cancelada ou já foi usada.',
};

export function cleanMotive(value) {
  if (typeof value !== 'string' || value.length > 250) return '';
  return value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
}

export function createTeamManagement(db, { guildId, rest, recruitmentRoleIds = [] }) {
  const find = db.prepare("SELECT * FROM teams WHERE guild_id = ? AND leader_id = ? AND state = 'active'");
  const findMember = db.prepare('SELECT joined_at FROM team_members WHERE guild_id = ? AND team_id = ? AND user_id = ?');
  const operations = db.prepare('SELECT kind, invite_id FROM team_participation_operations WHERE guild_id = ? AND team_id = ?');
  const findRoles = db.prepare('SELECT role_id FROM team_recruitment_roles WHERE team_id = ?');
  const recruitment = db.prepare('UPDATE teams SET recruitment = ?, updated_at = ? WHERE id = ?');
  const edit = db.prepare('UPDATE teams SET description = ?, updated_at = ? WHERE id = ?');
  const clearRoles = db.prepare('DELETE FROM team_recruitment_roles WHERE team_id = ?');
  const addRole = db.prepare('INSERT INTO team_recruitment_roles (team_id, role_id) VALUES (?, ?)');
  const transfer = db.prepare('UPDATE teams SET leader_id = ?, leadership_version = leadership_version + 1, updated_at = ? WHERE id = ?');
  const cancel = db.prepare("UPDATE team_invites SET state = 'CANCELLED', responded_at = ? WHERE guild_id = ? AND team_id = ? AND leader_id = ? AND state = 'PENDING'");

  function tx(run) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = run(); db.exec('COMMIT'); return result; }
    catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
  }

  function current(server, actor, expected) {
    const team = server === guildId && isSnowflake(actor) ? find.get(guildId, actor) : undefined;
    return team && (!expected || (team.id === expected.id && team.leadership_version === expected.leadership_version)) ? team : undefined;
  }

  function targetFor(server, actor, target, expected) {
    const team = current(server, actor, expected);
    if (!team) return { reason: 'leadership_changed' };
    const member = isSnowflake(target) && actor !== target && findMember.get(guildId, team.id, target);
    if (!member) return { reason: 'invalid_target' };
    return { team, joinedAt: member.joined_at };
  }

  async function availableRoles(timeout) {
    return recruitmentRoleIds.length ? eligibleRecruitmentRoles(
      await rest.get(Routes.guildRoles(guildId), { signal: AbortSignal.timeout(timeout) }), recruitmentRoleIds, guildId,
    ) : [];
  }

  return {
    targetFor,
    recruitment(server, actor, status) {
      return tx(() => {
        const team = current(server, actor);
        if (!team) return { reason: 'leadership_changed' };
        if (!['open', 'closed'].includes(status)) return { reason: 'invalid_status' };
        if (status === 'closed' && operations.all(guildId, team.id).some(({ kind, invite_id }) => kind === 'join' && !invite_id)) {
          return { reason: 'incompatible_operation' };
        }
        recruitment.run(status, new Date().toISOString(), team.id);
        return { team, recruitment: status };
      });
    },
    async editSnapshot(server, actor) {
      const team = current(server, actor);
      if (!team) return { reason: 'leadership_changed' };
      const roles = await availableRoles(1_800);
      if (!current(server, actor, team)) return { reason: 'leadership_changed' };
      return { team, roles, selected: findRoles.all(team.id).map(({ role_id }) => role_id) };
    },
    async edit(server, actor, expected, description, roleIds) {
      const team = current(server, actor, expected);
      if (!team) return { reason: 'leadership_changed' };
      const { draft, reason } = validateDraft({ name: team.name, recruitment: team.recruitment, description, roleIds });
      if (reason) return { reason };
      const available = roleIds.length ? await availableRoles(5_000) : [];
      if (roleIds.some((id) => !available.some((role) => role.id === id))) return { reason: 'invalid_roles' };
      return tx(() => {
        if (!current(server, actor, expected)) return { reason: 'leadership_changed' };
        edit.run(draft.description, new Date().toISOString(), team.id);
        clearRoles.run(team.id);
        for (const id of roleIds) addRole.run(team.id, id);
        return { team };
      });
    },
    transfer(server, actor, target, expected, joinedAt) {
      return tx(() => {
        const result = targetFor(server, actor, target, expected);
        if (result.reason) return result;
        if (result.joinedAt !== joinedAt) return { reason: 'invalid_target' };
        const { team } = result;
        if (operations.all(guildId, team.id).length) return { reason: 'incompatible_operation' };
        const now = new Date().toISOString();
        transfer.run(target, now, team.id);
        cancel.run(now, guildId, team.id, actor);
        return { team };
      });
    },
  };
}
