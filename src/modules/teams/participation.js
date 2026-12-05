import { randomUUID } from 'node:crypto';
import { DiscordAPIError, Routes } from 'discord.js';
import { isSnowflake } from '../../config/env.js';
import { logger } from '../../services/logger.js';
import { createTeamCooldowns } from './cooldowns.js';

export const participationPrefix = 'teams:member:';
export const isTeamId = (value) => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);

export const participationMessages = {
  invalid_participant: 'Esta ação de participação não está disponível para você.',
  team_unavailable: 'Esta equipe não está disponível.',
  recruitment_closed: 'O recrutamento desta equipe está fechado.',
  team_full: 'Esta equipe está lotada ou com as últimas vagas reservadas.',
  already_member: 'Você já faz parte de uma equipe.',
  active_cooldown: 'Você está no período de 24 horas de restrição à entrada voluntária.',
  participation_pending: 'Existe uma operação de participação pendente para sua conta. Aguarde ou fale com a administração.',
  not_member: 'Você não participa mais desta equipe.',
  leader_cannot_leave: 'Líderes não podem sair diretamente. Transfira a liderança antes de sair ou exclua a equipe se estiver sozinho.',
  stale_confirmation: 'Esta confirmação expirou, foi usada ou cancelada. Abra Minha equipe para iniciar novamente.',
  role_change_failed: 'O Discord recusou a alteração do cargo. Sua participação não foi alterada no SQLite.',
  participation_review: 'Não foi possível confirmar a operação. Fale com a administração para revisar sua participação.',
  execution_failed: 'Não foi possível concluir a operação de participação.',
};

export function createTeamParticipation(database, { writer, guildId, clock = Date.now }) {
  const cooldowns = createTeamCooldowns(database);
  const findTeam = database.prepare('SELECT * FROM teams WHERE guild_id = ? AND id = ?');
  const membership = database.prepare('SELECT team_id, joined_at FROM team_members WHERE guild_id = ? AND user_id = ?');
  const pending = database.prepare('SELECT 1 FROM team_participation_operations WHERE guild_id = ? AND user_id = ?');
  const count = database.prepare('SELECT COUNT(*) AS total FROM team_members WHERE guild_id = ? AND team_id = ?');
  const reserved = database.prepare("SELECT COUNT(*) AS total FROM team_participation_operations WHERE guild_id = ? AND team_id = ? AND kind = 'join'");
  const reserve = database.prepare(`
    INSERT INTO team_participation_operations (id, guild_id, user_id, team_id, role_id, kind, state, started_at, invite_id, actor_id, removal_reason)
    VALUES (?, ?, ?, ?, ?, ?, 'applying', ?, ?, ?, ?)
  `);
  const release = database.prepare('DELETE FROM team_participation_operations WHERE id = ?');
  const review = database.prepare("UPDATE team_participation_operations SET state = 'needs_review', discord_confirmed_at = ? WHERE id = ?");
  const add = database.prepare('INSERT INTO team_members (team_id, guild_id, user_id, joined_at) VALUES (?, ?, ?, ?)');
  const remove = database.prepare('DELETE FROM team_members WHERE guild_id = ? AND user_id = ? AND team_id = ? AND joined_at = ?');
  const touch = database.prepare('UPDATE teams SET updated_at = ? WHERE guild_id = ? AND id = ?');
  const findInvite = database.prepare('SELECT * FROM team_invites WHERE guild_id = ? AND invitee_id = ? AND id = ?');
  const updateInvite = database.prepare("UPDATE team_invites SET state = ?, responded_at = ? WHERE id = ? AND state = 'PENDING'");
  const cancelInvites = database.prepare(`UPDATE team_invites SET state = 'CANCELLED', responded_at = ?
    WHERE guild_id = ? AND invitee_id = ? AND state = 'PENDING'
      AND EXISTS (SELECT 1 FROM teams t WHERE t.id = team_invites.team_id AND t.state = 'active')`);

  function transaction(run) {
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      throw error;
    }
  }

  function check(kind, serverId, userId, teamId, joinedAt, invite, leadership) {
    if (serverId !== guildId || !isSnowflake(userId) || !isTeamId(teamId)) return { reason: 'invalid_participant' };
    const team = findTeam.get(guildId, teamId);
    if (team?.state !== 'active' || !isSnowflake(team.role_id) || team.role_id === guildId) return { reason: 'team_unavailable' };
    if (pending.get(guildId, userId)) return { reason: 'participation_pending' };
    const member = membership.get(guildId, userId);
    if (kind === 'leave') {
      if (leadership && (team.leader_id !== leadership.actor || team.leadership_version !== leadership.version)) {
        return { reason: 'leadership_changed' };
      }
      if (member?.team_id !== teamId) return { reason: 'not_member' };
      if (team.leader_id === userId) return { reason: 'leader_cannot_leave' };
      if (joinedAt !== undefined && member.joined_at !== joinedAt) return { reason: 'stale_confirmation' };
      return { team, joinedAt: member.joined_at };
    }

    if (invite ? invite.leader_id !== team.leader_id : team.recruitment !== 'open') {
      return { reason: invite ? 'invite_invalid' : 'recruitment_closed' };
    }
    if (member) return { reason: 'already_member' };
    const cooldown = !invite && cooldowns.active(guildId, userId, clock());
    if (cooldown) return { reason: 'active_cooldown', cooldown };
    if (count.get(guildId, teamId).total + reserved.get(guildId, teamId).total >= team.capacity) return { reason: 'team_full' };
    return { team };
  }

  function needsReview(id, confirmedAt = null) {
    try {
      review.run(confirmedAt, id);
    } catch {
      // A reserva original continua bloqueando a operação e pode ser reconciliada.
      logger.error('Falha ao atualizar o estado de revisão da participação.');
    }
    return { result: 'failure', reason: 'participation_review', operationId: id };
  }

  async function change(kind, serverId, userId, teamId, joinedAt, inviteId = null, leadership) {
    const operation = transaction(() => {
      let invite;
      const timestamp = new Date(clock()).toISOString();
      if (inviteId !== null) {
        if (serverId !== guildId || !isSnowflake(userId) || !isTeamId(inviteId)) return { reason: 'invite_invalid' };
        invite = findInvite.get(guildId, userId, inviteId);
        if (invite && findTeam.get(guildId, invite.team_id)?.state !== 'active') {
          return { reason: 'team_unavailable', teamId: invite.team_id };
        }
        if (invite?.state === 'EXPIRED') return { reason: 'invite_expired', teamId: invite.team_id };
        if (invite?.state !== 'PENDING') return { reason: 'invite_invalid' };
        if (pending.get(guildId, userId)) return { reason: 'participation_pending', teamId: invite.team_id };
        teamId = invite.team_id;
        if (invite.expires_at <= timestamp) {
          updateInvite.run('EXPIRED', timestamp, inviteId);
          return { reason: 'invite_expired', teamId };
        }
      }
      const checked = check(kind, serverId, userId, teamId, joinedAt, invite, leadership);
      if (checked.reason) return { ...checked, teamId };
      const id = randomUUID();
      reserve.run(id, guildId, userId, teamId, checked.team.role_id, kind, timestamp, inviteId, leadership?.actor ?? userId,
        kind === 'leave' ? (leadership ? 'expelled' : 'voluntary_leave') : null);
      return { ...checked, id };
    });
    if (operation.reason) return { result: 'denied', ...operation };

    const { id, team } = operation;
    const options = { reason: `GADGET participação ${id}`, signal: AbortSignal.timeout(8_000) };
    const route = Routes.guildMemberRole(guildId, userId, team.role_id);
    try {
      if (kind === 'join') await writer.put(route, options);
      else await writer.delete(route, options);
    } catch (error) {
      if (error instanceof DiscordAPIError && [400, 401, 403, 404].includes(error.status)) {
        try {
          if (release.run(id).changes === 1) return { result: 'failure', reason: 'role_change_failed', operationId: id, teamId };
        } catch {
          logger.error('Falha ao liberar a reserva após recusa do Discord.');
        }
      }
      return { ...needsReview(id), teamId };
    }

    const now = clock();
    const confirmedAt = new Date(now).toISOString();
    try {
      return transaction(() => {
        const current = findTeam.get(guildId, teamId);
        if (current?.state !== 'active' || current.role_id !== team.role_id) throw new Error('Estado da equipe alterado.');

        let cooldown;
        if (kind === 'join') {
          const invite = inviteId && findInvite.get(guildId, userId, inviteId);
          if ((inviteId ? invite?.state !== 'PENDING' || invite.leader_id !== current.leader_id : current.recruitment !== 'open') ||
              count.get(guildId, teamId).total >= current.capacity) throw new Error('Vaga indisponível.');
          add.run(teamId, guildId, userId, confirmedAt);
          if (inviteId && updateInvite.run('ACCEPTED', confirmedAt, inviteId).changes !== 1) throw new Error('Convite indisponível.');
          cancelInvites.run(confirmedAt, guildId, userId);
        } else {
          if ((leadership && (current.leader_id !== leadership.actor || current.leadership_version !== leadership.version)) ||
              current.leader_id === userId || remove.run(guildId, userId, teamId, operation.joinedAt).changes !== 1) {
            throw new Error('Vínculo alterado.');
          }
          cooldown = cooldowns.apply(guildId, userId, leadership ? 'expelled' : 'voluntary_leave', now);
        }
        touch.run(confirmedAt, guildId, teamId);
        if (release.run(id).changes !== 1) throw new Error('Reserva indisponível.');
        return { result: 'success', team: current, occupied: count.get(guildId, teamId).total, cooldown, operationId: id };
      });
    } catch {
      return { ...needsReview(id, confirmedAt), teamId };
    }
  }

  return {
    previewLeave: (serverId, userId, teamId) => check('leave', serverId, userId, teamId),
    expel: (serverId, actor, userId, teamId, version, joinedAt) =>
      change('leave', serverId, userId, teamId, joinedAt, null, { actor, version }),
    join: (serverId, userId, teamId) => change('join', serverId, userId, teamId),
    acceptInvite: (serverId, userId, inviteId) => isTeamId(inviteId)
      ? change('join', serverId, userId, undefined, undefined, inviteId)
      : { result: 'denied', reason: 'invite_invalid' },
    leave: (serverId, userId, teamId, joinedAt) => typeof joinedAt === 'string'
      ? change('leave', serverId, userId, teamId, joinedAt)
      : { result: 'denied', reason: 'stale_confirmation' },
  };
}
