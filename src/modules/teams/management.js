import { Routes } from 'discord.js';
import { isSnowflake } from '../../config/env.js';
import { eligibleRecruitmentRoles, validateDraft } from './creation-rules.js';

import { createTeamRename, renameAuditEvent, renameMessages } from './rename.js';

export const managementPrefix = 'teams:manage:';
export const managementMessages = {
  ...renameMessages,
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

export function createTeamManagement(db, config) {
  const { guildId, rest, recruitmentRoleIds = [] } = config;
  const rename = createTeamRename(db, config);
  const find = db.prepare("SELECT * FROM teams WHERE guild_id = ? AND leader_id = ? AND state = 'active' AND leadership_review_at IS NULL");
  const findMember = db.prepare('SELECT joined_at FROM team_members WHERE guild_id = ? AND team_id = ? AND user_id = ?');
  const operations = db.prepare('SELECT kind, invite_id, admin_motive FROM team_participation_operations WHERE guild_id = ? AND team_id = ?');
  const findRoles = db.prepare('SELECT role_id FROM team_recruitment_roles WHERE team_id = ?');
  const edit = db.prepare(`UPDATE teams SET name = ?, normalized_name = ?, description = ?, recruitment = ?,
    management_version = management_version + 1, updated_at = ? WHERE id = ?`);
  const clearRoles = db.prepare('DELETE FROM team_recruitment_roles WHERE team_id = ?');
  const addRole = db.prepare('INSERT INTO team_recruitment_roles (team_id, role_id) VALUES (?, ?)');
  const transfer = db.prepare('UPDATE teams SET leader_id = ?, leadership_returned_at = NULL, leadership_version = leadership_version + 1, updated_at = ? WHERE id = ?');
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

  function save(team, draft) {
    edit.run(draft.name, draft.normalizedName, draft.description, draft.recruitment, new Date().toISOString(), team.id);
    clearRoles.run(team.id);
    for (const id of draft.roleIds) addRole.run(team.id, id);
  }

  function finalize(team, draft, result, audit) {
    tx(() => {
      save(team, draft);
      rename.complete(team.id);
      audit?.persist(result, result.source.interactionId);
    });
  }

  return {
    targetFor,
    async editSnapshot(server, actor) {
      const team = current(server, actor);
      if (!team) return { reason: 'leadership_changed' };
      const roles = await availableRoles(1_800);
      const latest = current(server, actor, team);
      if (!latest) return { reason: 'leadership_changed' };
      return { team: latest, roles, selected: findRoles.all(team.id).map(({ role_id }) => role_id) };
    },
    async edit(server, actor, expected, input, source, audit) {
      if (!current(server, actor, expected)) return { reason: 'leadership_changed' };
      const { draft, reason } = validateDraft(input);
      if (reason) return { reason };
      const available = draft.roleIds.length ? await availableRoles(5_000) : [];
      if (draft.roleIds.some((id) => !available.some((role) => role.id === id))) return { reason: 'invalid_roles' };
      const operation = tx(() => {
        const team = current(server, actor, expected);
        if (!team) return { reason: 'leadership_changed' };
        if (team.management_version !== expected.management_version) return { reason: 'stale_management' };
        const renamed = draft.name !== team.name;
        const pending = operations.all(guildId, team.id);
        if ((renamed && pending.length) || (draft.recruitment === 'closed' &&
            pending.some(({ kind, invite_id, admin_motive }) => kind === 'join' && !invite_id && !admin_motive))) return { reason: 'incompatible_operation' };
        if (renamed) {
          if (rename.conflict(team, draft.normalizedName)) return { reason: 'duplicate_name' };
          if (!rename.reserve(team, draft, source)) return { reason: 'execution_failed' };
          audit?.intent(source.interactionId, team.id);
          return { team: { ...team, state: 'needs_review' }, renamed };
        }
        save(team, draft);
        const result = { team, recruitment: draft.recruitment };
        audit?.persist(result, source?.interactionId);
        return result;
      });
      return operation.renamed ? rename.apply(operation.team,
        (team, draft, result) => finalize(team, draft, result, audit), audit) : operation;
    },
    async recoverRename(teamId, recordAudit) {
      const team = tx(() => rename.claim(teamId));
      if (!team) return { reason: 'rename_unavailable' };
      return rename.apply(team, (original, draft, result) => finalize(original, draft, result, recordAudit?.persist && {
        persist: (outcome, operationId) => recordAudit.persist({ ...renameAuditEvent(guildId, outcome), operationId }),
      }), undefined, true);
    },
    transfer(server, actor, target, expected, joinedAt, audit) {
      return tx(() => {
        const result = targetFor(server, actor, target, expected);
        if (result.reason) return result;
        if (result.joinedAt !== joinedAt) return { reason: 'invalid_target' };
        const { team } = result;
        if (operations.all(guildId, team.id).length) return { reason: 'incompatible_operation' };
        const now = new Date().toISOString();
        transfer.run(target, now, team.id);
        cancel.run(now, guildId, team.id, actor);
        audit?.persist({ team });
        return { team };
      });
    },
  };
}
