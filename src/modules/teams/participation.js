import { randomUUID } from 'node:crypto';
import { DiscordAPIError, Routes } from 'discord.js';
import { isSnowflake } from '../../config/env.js';
import { logger } from '../../services/logger.js';
import { isUnprivilegedTeamRole } from './creation-rules.js';
import { immediateTransaction } from '../../database/transaction.js';
import { isUnknownMember } from './member-presence.js';
import { createTeamCooldowns } from './cooldowns.js';

export const participationPrefix = 'teams:member:';
export const isTeamId = (value) => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);

export const participationMessages = {
  invalid_participant: 'Esta ação de participação não está disponível para você.',
  leadership_review: 'A equipe está sem liderança válida e aguarda revisão administrativa.',
  team_unavailable: 'Esta equipe não está disponível.',
  recruitment_closed: 'O recrutamento desta equipe está fechado.',
  team_full: 'Esta equipe está lotada ou com as últimas vagas reservadas.',
  already_member: 'Você já faz parte de uma equipe.',
  active_cooldown: 'Você está no período de 24 horas de restrição à entrada voluntária.',
  participation_pending: 'Existe uma operação de participação pendente para sua conta. Aguarde ou fale com a administração.',
  not_member: 'Você não participa mais desta equipe.',
  leader_cannot_leave: 'Líderes não podem sair diretamente. Transfira a liderança antes de sair ou exclua a equipe se estiver sozinho.',
  stale_confirmation: 'Esta confirmação expirou, foi usada ou cancelada. Abra Minha equipe para iniciar novamente.',
  unsafe_team_role: 'O cargo da equipe precisa de revisão antes de permitir novas entradas.',
  unsafe_team_channels: 'A privacidade dos canais precisa de revisão antes de permitir novas entradas.',
  role_check_failed: 'Não foi possível verificar o cargo da equipe. Tente novamente.',
  reserved_team_seat: 'Aguarde a conclusão da entrada que já reservou a última vaga da equipe.',
  role_change_failed: 'O Discord recusou a alteração do cargo. Sua participação não foi alterada no SQLite.',
  participation_review: 'Não foi possível confirmar a operação. Fale com a administração para revisar sua participação.',
  execution_failed: 'Não foi possível concluir a operação de participação.',
};

export function createTeamParticipation(database, { writer, guildId, checkTeamPrivacy, clock = Date.now }) {
  const cooldowns = createTeamCooldowns(database);
  const findTeam = database.prepare('SELECT * FROM teams WHERE guild_id = ? AND id = ?');
  const membership = database.prepare('SELECT team_id, joined_at FROM team_members WHERE guild_id = ? AND user_id = ?');
  const pending = database.prepare('SELECT 1 FROM team_participation_operations WHERE guild_id = ? AND user_id = ?');
  const teamPending = database.prepare('SELECT 1 FROM team_participation_operations WHERE guild_id = ? AND team_id = ?');
  const leaderRemoval = database.prepare('SELECT 1 FROM team_participation_operations WHERE guild_id = ? AND team_id = ? AND successor_id IS NOT NULL');
  const departure = database.prepare('SELECT 1 FROM team_member_departures WHERE guild_id = ? AND team_id = ? AND user_id = ? AND binding = ?');
  const recoveringLeader = database.prepare('SELECT 1 FROM team_leadership_recoveries WHERE team_id = ?');
  const transfer = database.prepare(`UPDATE teams SET leader_id = ?, leadership_version = leadership_version + 1,
    leadership_review_at = NULL, leadership_review_until = NULL, leadership_returned_at = NULL, leadership_abandoned = 0, leadership_notice_pending = 0 WHERE guild_id = ? AND id = ?`);
  const cancelLeaderInvites = database.prepare(`UPDATE team_invites SET state = 'CANCELLED', responded_at = ?
    WHERE guild_id = ? AND team_id = ? AND leader_id = ? AND state = 'PENDING'`);
  const adminDetails = database.prepare(`UPDATE team_participation_operations SET admin_motive = ?, successor_id = ?,
    admin_interaction_id = ?, admin_channel_id = ? WHERE id = ?`);
  const findAdminOperation = database.prepare(`SELECT * FROM team_participation_operations WHERE guild_id = ? AND id = ? AND admin_motive IS NOT NULL`);
  const count = database.prepare('SELECT COUNT(*) AS total FROM team_members WHERE guild_id = ? AND team_id = ?');
  const reserved = database.prepare("SELECT COUNT(*) AS total FROM team_participation_operations WHERE guild_id = ? AND team_id = ? AND kind = 'join'");
  const reservedOrdinary = database.prepare(`SELECT 1 FROM team_participation_operations
    WHERE guild_id = ? AND team_id = ? AND kind = 'join' AND admin_motive IS NULL`);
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
      AND (? OR EXISTS (SELECT 1 FROM teams t WHERE t.id = team_invites.team_id AND t.state = 'active'))`);

  const transaction = (run) => immediateTransaction(database, run);

  function check(kind, serverId, userId, teamId, joinedAt, invite, leadership, admin) {
    if (serverId !== guildId || !isSnowflake(userId) || !isTeamId(teamId)) return { reason: 'invalid_participant' };
    const team = findTeam.get(guildId, teamId);
    if (team?.state !== 'active' || !isSnowflake(team.role_id) || team.role_id === guildId) return { reason: 'team_unavailable' };
    if (team.leadership_review_at && (kind === 'join' || leadership)) return { reason: 'leadership_review', team };
    if (pending.get(guildId, userId) || leaderRemoval.get(guildId, teamId)) return { reason: 'participation_pending' };
    const member = membership.get(guildId, userId);
    if (kind === 'leave') {
      if (leadership && (team.leader_id !== leadership.actor || team.leadership_version !== leadership.version)) {
        return { reason: 'leadership_changed' };
      }
      if (member?.team_id !== teamId) return { reason: 'not_member' };
      if (team.leader_id === userId) {
        if (recoveringLeader.get(teamId)) return { reason: 'participation_pending', team };
        if (!admin) return { reason: 'leader_cannot_leave' };
        if (count.get(guildId, teamId).total === 1) return { reason: 'admin_last_leader', team };
        const next = isSnowflake(admin.successor) && membership.get(guildId, admin.successor);
        if (admin.successor === userId || next?.team_id !== teamId ||
            departure.get(guildId, teamId, admin.successor, next.joined_at)) return { reason: 'admin_successor', team };
        if (teamPending.get(guildId, teamId)) return { reason: 'participation_pending', team };
      } else if (admin?.successor) return { reason: 'admin_unexpected_successor', team };
      if (joinedAt !== undefined && member.joined_at !== joinedAt) return { reason: 'stale_confirmation' };
      return { team, joinedAt: member.joined_at,
        successorJoinedAt: admin?.successor ? membership.get(guildId, admin.successor).joined_at : undefined };
    }

    if (admin) {
      if (member) return { reason: 'already_member', team, currentTeam: findTeam.get(guildId, member.team_id) };
      if (reservedOrdinary.get(guildId, teamId) &&
          count.get(guildId, teamId).total + reserved.get(guildId, teamId).total >= team.capacity) {
        return { reason: 'reserved_team_seat', team };
      }
      return { team };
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

  function recordFailure(id, team, reason, audit, keepReservation = false, confirmedAt = null) {
    const failure = { result: 'failure', reason, operationId: id, teamId: team.id, team };
    try {
      return transaction(() => {
        if (keepReservation) review.run(confirmedAt, id);
        else if (release.run(id).changes !== 1) throw new Error('Reserva indisponível.');
        audit?.persist(failure, id);
        return failure;
      });
    } catch {
      // A intenção e a reserva original sobrevivem se não for possível gravar o resultado.
      try { review.run(confirmedAt, id); }
      catch { logger.error('Falha ao atualizar o estado de revisão da participação.'); }
      return { ...failure, reason: 'participation_review' };
    }
  }

  async function change(kind, serverId, userId, teamId, joinedAt, inviteId = null, leadership, admin, audit) {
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
          const expired = { result: 'denied', reason: 'invite_expired', teamId };
          audit?.persist(expired, inviteId);
          return expired;
        }
      }
      const checked = check(kind, serverId, userId, teamId, joinedAt, invite, leadership, admin);
      if (checked.reason) return { ...checked, teamId };
      if (admin && (checked.team.leadership_version !== admin.version || checked.team.role_id !== admin.roleId || checked.team.name !== admin.name ||
          checked.successorJoinedAt !== admin.successorJoinedAt)) {
        return { reason: 'stale_confirmation', team: checked.team, teamId };
      }
      const id = randomUUID();
      reserve.run(id, guildId, userId, teamId, checked.team.role_id, kind, timestamp, inviteId, admin?.actor ?? leadership?.actor ?? userId,
        kind === 'leave' ? (admin ? 'admin_removed' : leadership ? 'expelled' : 'voluntary_leave') : null);
      if (admin) adminDetails.run(admin.motive, admin.successor ?? null, admin.interactionId, admin.channelId, id);
      audit?.intent(id, teamId);
      const reserved = { ...checked, id };
      if (admin?.skipRoleRemoval && kind === 'leave') {
        return { finalized: commitChange({ operation: reserved, kind, teamId, userId, inviteId, admin, audit }) };
      }
      return reserved;
    });
    if (operation.finalized) return operation.finalized;
    if (operation.reason) return { result: 'denied', ...operation };

    const { id, team } = operation;
    if (kind === 'join') {
      let reason;
      try {
        const role = await writer.get(Routes.guildRole(guildId, team.role_id), { signal: AbortSignal.timeout(5_000) });
        if (!isUnprivilegedTeamRole(role, team.role_id, guildId)) reason = 'unsafe_team_role';
        else {
          const issue = await checkTeamPrivacy?.(team);
          if (issue) {
            logger.warn(`Privacidade dos canais da equipe não confirmada (${issue}).`);
            reason = 'unsafe_team_channels';
          }
        }
      } catch {
        reason = 'role_check_failed';
      }
      if (reason) return recordFailure(id, team, reason, audit);
      if (departure.get(guildId, teamId, userId, id)) return recordFailure(id, team, 'invalid_participant', audit);
      if (findTeam.get(guildId, teamId).leadership_review_at) return recordFailure(id, team, 'leadership_review', audit);
    }
    const options = { reason: `GADGET participação ${id}`, signal: AbortSignal.timeout(8_000) };
    const route = Routes.guildMemberRole(guildId, userId, team.role_id);
    try {
      if (kind === 'join') await writer.put(route, options);
      else await writer.delete(route, options);
    } catch (error) {
      if (kind === 'leave' && admin && isUnknownMember(error)) {
        return finalize({ operation, kind, teamId, userId, inviteId, leadership, admin, audit });
      }
      const rejected = error instanceof DiscordAPIError && [400, 401, 403, 404].includes(error.status);
      return recordFailure(id, team, rejected ? 'role_change_failed' : 'participation_review', audit, !rejected);
    }

    return finalize({ operation, kind, teamId, userId, inviteId, leadership, admin, audit });
  }

  function finalize({ operation, kind, teamId, userId, inviteId, leadership, admin, audit, recovering = false }) {
    const { id, team } = operation;
    try {
      return transaction(() => commitChange({ operation, kind, teamId, userId, inviteId, leadership, admin, audit }));
    } catch {
      if (recovering) return { result: 'failure', reason: 'participation_review', operationId: id, teamId, team };
      return recordFailure(id, team, 'participation_review', audit, true, new Date(clock()).toISOString());
    }
  }

  function commitChange({ operation, kind, teamId, userId, inviteId, leadership, admin, audit }) {
    const { id, team } = operation;
    const now = clock();
    const confirmedAt = new Date(now).toISOString();
    const current = findTeam.get(guildId, teamId);
    if (current?.state !== 'active' || current.role_id !== team.role_id) throw new Error('Estado da equipe alterado.');

    let cooldown;
    if (kind === 'join') {
      if (departure.get(guildId, teamId, userId, id)) throw new Error('Saída durante o ingresso.');
      const invite = inviteId && findInvite.get(guildId, userId, inviteId);
      if (!admin && ((inviteId ? invite?.state !== 'PENDING' || invite.leader_id !== current.leader_id : current.recruitment !== 'open') ||
          count.get(guildId, teamId).total >= current.capacity)) throw new Error('Vaga indisponível.');
      add.run(teamId, guildId, userId, confirmedAt);
      if (inviteId && updateInvite.run('ACCEPTED', confirmedAt, inviteId).changes !== 1) throw new Error('Convite indisponível.');
      cancelInvites.run(confirmedAt, guildId, userId, admin ? 1 : 0);
    } else {
      if (admin?.successor) {
        const next = membership.get(guildId, admin.successor);
        if (current.leader_id !== userId || next?.team_id !== teamId ||
            departure.get(guildId, teamId, admin.successor, next.joined_at)) {
          throw new Error('Sucessão indisponível.');
        }
        transfer.run(admin.successor, guildId, teamId);
        cancelLeaderInvites.run(confirmedAt, guildId, teamId, userId);
      }
      if ((leadership && (current.leader_id !== leadership.actor || current.leadership_version !== leadership.version)) ||
          (current.leader_id === userId && !admin?.successor) ||
          remove.run(guildId, userId, teamId, operation.joinedAt).changes !== 1) {
        throw new Error('Vínculo alterado.');
      }
      const departed = (current.leadership_review_at && admin?.successor) ||
        departure.get(guildId, teamId, userId, operation.joinedAt);
      const reason = departed ? 'guild_departure' : admin ? 'admin_removed' : leadership ? 'expelled' : 'voluntary_leave';
      cooldown = cooldowns.apply(guildId, userId, reason, now);
    }
    touch.run(confirmedAt, guildId, teamId);
    if (release.run(id).changes !== 1) throw new Error('Reserva indisponível.');
    const result = {
      result: 'success', team: current, occupied: count.get(guildId, teamId).total, cooldown, operationId: id,
      successor: admin?.successor, leadership: current.leadership_review_at && admin?.successor ? 'resolved' : undefined,
    };
    audit?.persist(result, id);
    return result;
  }

  return {
    previewAdmin: (kind, server, user, team, successor) =>
      check(kind, server, user, team, undefined, undefined, undefined, { successor }),
    adminChange: (kind, server, user, team, joinedAt, admin, audit) =>
      change(kind, server, user, team, joinedAt, null, undefined, admin, audit),
    pending: (user) => Boolean(pending.get(guildId, user)),
    adminReservation: (id) => findAdminOperation.get(guildId, id),
    reconcileAdmin(row, rolePresent, audit) {
      const current = findAdminOperation.get(guildId, row.id);
      const team = findTeam.get(guildId, row.team_id);
      if (!current || team?.state !== 'active' || team.role_id !== row.role_id) return { reason: 'stale_confirmation' };
      if (rolePresent !== (row.kind === 'join')) return { reason: 'participation_review' };
      return finalize({ operation: { id: row.id, team, joinedAt: membership.get(guildId, row.user_id)?.joined_at },
        kind: row.kind, teamId: row.team_id, userId: row.user_id, admin: { successor: row.successor_id }, audit, recovering: true });
    },
    previewLeave: (serverId, userId, teamId) => check('leave', serverId, userId, teamId),
    expel: (serverId, actor, userId, teamId, version, joinedAt, audit) =>
      change('leave', serverId, userId, teamId, joinedAt, null, { actor, version }, undefined, audit),
    join: (serverId, userId, teamId, audit) => change('join', serverId, userId, teamId, undefined, null, undefined, undefined, audit),
    acceptInvite: (serverId, userId, inviteId, audit) => isTeamId(inviteId)
      ? change('join', serverId, userId, undefined, undefined, inviteId, undefined, undefined, audit)
      : { result: 'denied', reason: 'invite_invalid' },
    leave: (serverId, userId, teamId, joinedAt, audit) => typeof joinedAt === 'string'
      ? change('leave', serverId, userId, teamId, joinedAt, null, undefined, undefined, audit)
      : { result: 'denied', reason: 'stale_confirmation' },
  };
}
