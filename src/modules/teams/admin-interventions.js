import { PermissionFlagsBits, PermissionsBitField, Routes } from 'discord.js';
import { immediateTransaction } from '../../database/transaction.js';
import { mutationAudit } from '../../services/mutation-audit.js';
import { isSnowflake } from '../../config/env.js';
import { compareRoles, assignedRoles } from './creation.js';
import { isUnprivilegedTeamRole } from './creation-rules.js';
import { createTeamCooldowns } from './cooldowns.js';
import { cleanMotive } from './management.js';
import { fetchGuildMember } from './member-presence.js';
import { isTeamId } from './participation.js';

export const adminInterventionPrefix = 'teams:admin:';
export const interventionKinds = { adicionar: 'join', remover: 'leave', 'resetar-cooldown': 'reset' };
export const interventionMessages = {
  admin_denied: 'Você não tem autorização para esta operação.',
  admin_invalid: 'Selecione um membro e informe um motivo válido.',
  admin_invalid_removal: 'Informe exatamente uma identificação válida (menção ou ID) e um motivo.',
  admin_member: 'Selecione um membro humano deste servidor.',
  admin_successor: 'Selecione outro integrante da mesma equipe como novo líder.',
  admin_unexpected_successor: 'Informe um sucessor somente ao remover o líder.',
  admin_last_leader: 'O líder é o único integrante. Utilize /admin equipe excluir.',
  admin_no_cooldown: 'O membro está sem cooldown ativo. Nenhuma alteração é necessária.',
  admin_permissions: 'Revise o cargo da equipe e as permissões e a hierarquia do bot.',
  admin_role_mismatch: 'O cargo no Discord diverge do vínculo registrado. Revise antes de continuar.',
};

export function createAdminInterventions(db, { participation, guildId, adminUserIds, rest, botUserId, recruitmentRoleIds = [], clock = Date.now }) {
  const cooldowns = createTeamCooldowns(db);
  const activeTeams = db.prepare(`
    SELECT id AS value, name FROM teams WHERE guild_id = ? AND state = 'active'
      AND instr(normalized_name, ?) > 0 ORDER BY normalized_name, id LIMIT 25
  `);
  const sharedRole = db.prepare('SELECT 1 FROM team_recruitment_roles WHERE role_id = ?');
  const allowed = (guild, actor) => guild === guildId && isSnowflake(actor) && adminUserIds.includes(actor);

  function preview(request) {
    const { guild, actor, user, teamId, successor, kind, motive } = request;
    if (!allowed(guild, actor)) return { reason: 'admin_denied' };
    if (!isSnowflake(user) || !cleanMotive(motive) || !['join', 'leave', 'reset'].includes(kind)) {
      return { reason: kind === 'leave' ? 'admin_invalid_removal' : 'admin_invalid' };
    }
    if (kind !== 'reset') return participation.previewAdmin(kind, guild, user, teamId, successor);
    if (participation.pending(user)) return { reason: 'participation_pending' };
    const cooldown = cooldowns.active(guild, user, clock());
    return cooldown ? { cooldown } : { reason: 'admin_no_cooldown' };
  }

  function roleIsSafe(role) {
    return role && isUnprivilegedTeamRole(role, role.id, guildId) &&
      !recruitmentRoleIds.includes(role.id) && !sharedRole.get(role.id);
  }

  const fetchMember = (user) => fetchGuildMember(rest, guildId, user);

  return {
    allowed,
    preview,
    autocomplete(guild, actor, query) {
      if (!allowed(guild, actor) || typeof query !== 'string' || query.length > 100) return [];
      const value = query.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('pt-BR');
      return activeTeams.all(guild, value).map(({ name, value }) => ({ name, value }));
    },
    async execute(request, expected, source, audit) {
      const operation = preview(request);
      if (operation.reason) return { ...operation, result: 'denied' };
      const { guild, actor, kind, user, teamId, successor, motive } = request;
      if (kind === 'reset') {
        return immediateTransaction(db, () => {
          if (!cooldowns.reset(guild, user, expected.cooldown, clock())) return { reason: 'stale_confirmation', result: 'denied' };
          const result = { cooldown: expected.cooldown, result: 'success' };
          audit?.persist(result, source.interactionId);
          return result;
        });
      }

      const { team, joinedAt, successorJoinedAt } = operation;
      if (joinedAt !== expected.joinedAt || successorJoinedAt !== expected.successorJoinedAt ||
          team.leadership_version !== expected.team.leadership_version || team.role_id !== expected.team.role_id || team.name !== expected.team.name) return { team, reason: 'stale_confirmation', result: 'denied' };
      const botId = botUserId();
      if (!isSnowflake(botId) || !isSnowflake(source.interactionId) || !isSnowflake(source.channelId)) {
        return { team, reason: 'admin_permissions', result: 'failure' };
      }
      const [bot, roles, nextLeader] = await Promise.all([
        fetchMember(botId),
        rest.get(Routes.guildRoles(guild), { signal: AbortSignal.timeout(5_000) }),
        successor ? fetchMember(successor) : null,
      ]);
      const member = await fetchMember(user);
      if ((member === null && kind !== 'leave') || member?.user.bot || (successor && (!nextLeader || nextLeader.user.bot))) {
        return { team, reason: 'admin_member', result: 'denied' };
      }
      const role = roles.find(({ id }) => id === team.role_id);
      const botRoles = bot?.user?.id === botId ? assignedRoles(roles, bot, guild) : [];
      const permissions = new PermissionsBitField(botRoles.map((entry) => BigInt(entry.permissions)));
      if (!roleIsSafe(role) || botRoles.some(({ id }) => id === role.id) ||
          !permissions.has(PermissionFlagsBits.ManageRoles) || !botRoles.some((entry) => entry.id !== guild && compareRoles(entry, role) > 0)) {
        return { team, reason: 'admin_permissions', result: 'failure' };
      }
      const skipRoleRemoval = kind === 'leave' && (member === null ||
        (team.leadership_review_at && team.leader_id === user && !member.roles.includes(role.id)));
      if ((!skipRoleRemoval && member.roles.includes(role.id) !== (kind === 'leave')) || (successor && !nextLeader.roles.includes(role.id))) {
        return { team, reason: 'admin_role_mismatch', result: 'failure' };
      }
      if (!allowed(guild, actor)) return { team, reason: 'admin_denied', result: 'denied' };
      return participation.adminChange(kind, guild, user, teamId, joinedAt, {
        actor, successor, successorJoinedAt, motive, skipRoleRemoval, version: team.leadership_version, roleId: team.role_id, name: team.name, ...source,
      }, audit);
    },
    async recover(id, recordAudit) {
      const row = isTeamId(id) && participation.adminReservation(id);
      if (!row) return { reason: 'stale_confirmation' };
      const [member, roles, successor] = await Promise.all([
        fetchMember(row.user_id),
        rest.get(Routes.guildRoles(guildId), { signal: AbortSignal.timeout(5_000) }),
        row.successor_id ? fetchMember(row.successor_id) : null,
      ]);
      if (!roleIsSafe(roles.find(({ id }) => id === row.role_id))) return { reason: 'admin_permissions', row };
      if (!(member === null && row.kind === 'leave') && (member?.user?.id !== row.user_id || member.user.bot)) {
        return { reason: 'admin_member', row };
      }
      if (row.successor_id && (successor?.user?.id !== row.successor_id ||
          successor.user.bot || !successor.roles.includes(row.role_id))) return { reason: 'admin_successor', row };
      const request = { guild: guildId, actor: row.actor_id, user: row.user_id, kind: row.kind, motive: row.admin_motive };
      const source = { interactionId: row.admin_interaction_id, channelId: row.admin_channel_id };
      const audit = mutationAudit(recordAudit, source, `team.admin.${row.kind}`,
        (result) => interventionAudit(request, source, result, 'recovered'));
      const operation = participation.reconcileAdmin(row, member?.roles.includes(row.role_id) ?? false, audit);
      return { ...operation, row };
    },
  };
}

export function interventionAudit(request, source, operation, status) {
  const { team, occupied, cooldown } = operation;
  const result = operation.result ?? (operation.reason ? 'denied' : 'info');
  const event = {
    guildId: request.guild, actorUserId: request.actor, targetUserId: request.user, teamId: team?.id ?? operation.teamId,
    ...source, result, origin: source.origin ?? 'button',
    metadata: { kind: request.kind, motive: request.motive, name: team?.name, capacity: team?.capacity,
      occupied, reason: operation.reason, successor: operation.successor, cooldownEnd: cooldown?.expires_at,
      operationId: operation.operationId, status, leadership: operation.leadership },
  };
  const action = status === 'cancelled' ? status : result === 'success' ? request.kind : result;
  return [
    { ...event, action: `team.admin.${action}` },
    ...(status === 'recovered' ? [{ ...event, action: 'team.admin.recovered' }] : []),
    ...(result === 'success' && operation.successor ? [{ ...event, action: 'team.admin.leadership' }] : []),
  ];
}
