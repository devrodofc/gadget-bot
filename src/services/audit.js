import { randomBytes } from 'node:crypto';
import { ChannelType, OverwriteType, PermissionFlagsBits, Routes } from 'discord.js';
import { commandEntries } from '../commands/command-paths.js';
import { isSnowflake } from '../config/env.js';
import { creationMessages, normalizeTeamName, recruitmentLabels, teamChannels } from '../modules/teams/creation-rules.js';
import { panelActions } from '../modules/teams/panel-actions.js';
import { inviteMessages } from '../modules/teams/invites.js';
import { cleanMotive, managementMessages } from '../modules/teams/management.js';
import { interventionMessages } from '../modules/teams/admin-interventions.js';
import { deletionMessages } from '../modules/teams/deletion-rules.js';
import { cooldownLabels } from '../modules/teams/cooldowns.js';
import { isTeamId, participationMessages } from '../modules/teams/participation.js';
import { auditLogMessage } from '../templates/audit-log.js';
import { logger } from './logger.js';

const summaries = {
  success: () => logger.info('Ação concluída e registrada na auditoria.'),
  denied: () => logger.warn('Tentativa sem autorização registrada na auditoria.'),
  failure: () => logger.error('Falha na execução da ação registrada na auditoria.'),
  info: () => logger.info('Informação administrativa registrada na auditoria.'),
};

const reasons = {
  success: null,
  denied: 'missing_permission',
  failure: 'execution_failed',
  info: null,
};

const uuidPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const creationStages = new Set(['reserved', 'role', 'category', ...teamChannels.map(({ purpose }) => purpose), 'assign_role', 'finalize']);

function participationMetadata({ action, origin, result, metadata }) {
  if (origin !== 'button' || !metadata) return;
  const { reason, name, occupied, capacity, operationId, cooldown } = metadata;
  if (action === 'team.cooldown') {
    if (result !== 'success' || !cooldown || !Object.hasOwn(cooldownLabels, cooldown.reason)) return;
    const { started_at, expires_at } = cooldown;
    if (![started_at, expires_at].every((date) => typeof date === 'string' &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(date) && Number.isFinite(Date.parse(date)))) return;
    return { cooldown: { started_at, expires_at, reason: cooldown.reason } };
  }
  if (result === 'success') {
    if (typeof name !== 'string' || normalizeTeamName(name)?.name !== name ||
        !Number.isSafeInteger(occupied) || occupied < 1 || !Number.isSafeInteger(capacity) || capacity < 1) return;
    return { name, occupied, capacity, ...(isTeamId(operationId) ? { operationId } : {}) };
  }
  if (['denied', 'failure'].includes(result) && Object.hasOwn(participationMessages, reason)) {
    return { reason, ...(isTeamId(operationId) ? { operationId } : {}) };
  }
}

export function createAuditService(database, { rest, guildId, logChannelId, commands, adminUserIds = [] }) {
  const admins = [...new Set(adminUserIds.filter(isSnowflake))].slice(0, 100);
  const commandNames = new Set(commands.flatMap((command) => commandEntries(command).map(({ path }) => path)));
  const actions = new Map([
    ...['join', 'leave', 'reset', 'leadership', 'denied', 'failure', 'cancelled', 'recovered'].map((action) =>
      [`team.admin.${action}`, ({ origin, metadata }) => {
        if (!['button', 'slash_command'].includes(origin) || !metadata) return;
        const { kind, motive, name, capacity, occupied, reason, successor, cooldownEnd, operationId, status } = metadata;
        return {
          ...(['join', 'leave', 'reset'].includes(kind) ? { kind } : {}),
          ...(cleanMotive(motive) ? { motive: cleanMotive(motive) } : {}),
          ...(typeof name === 'string' && normalizeTeamName(name)?.name === name ? { name } : {}),
          ...(Number.isSafeInteger(capacity) && capacity > 0 ? { capacity } : {}),
          ...(Number.isSafeInteger(occupied) && occupied > 0 ? { occupied } : {}),
          ...(Object.hasOwn(interventionMessages, reason) || Object.hasOwn(participationMessages, reason) ? { reason } : {}),
          ...(isSnowflake(successor) ? { successor } : {}),
          ...(typeof cooldownEnd === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(cooldownEnd) &&
            Number.isFinite(Date.parse(cooldownEnd)) ? { cooldownEnd } : {}),
          ...(isTeamId(operationId) ? { operationId } : {}),
          ...(['cancelled', 'recovered'].includes(status) ? { status } : {}),
        };
      }]),
    ['team.delete', ({ origin, metadata }) => {
      if (!['button', 'slash_command'].includes(origin) || !metadata) return;
      const { name, motive, reason, mode, affected, recovery, removed, remaining, cancelled } = metadata;
      return {
        ...(typeof name === 'string' && normalizeTeamName(name)?.name === name ? { name } : {}),
        ...(mode === 'admin' && cleanMotive(motive) ? { motive: cleanMotive(motive) } : {}),
        ...(['leader', 'admin'].includes(mode) ? { mode } : {}),
        ...(Object.hasOwn(deletionMessages, reason) ? { reason } : {}),
        ...(Number.isSafeInteger(affected) && affected > 0 ? { affected } : {}),
        ...(Number.isSafeInteger(removed) && removed >= 0 && removed <= teamChannels.length + 2 ? { removed } : {}),
        ...(Number.isSafeInteger(remaining) && remaining >= 0 && remaining <= teamChannels.length + 2 ? { remaining } : {}),
        ...(recovery === true ? { recovery } : {}),
        ...(cancelled === true ? { cancelled } : {}),
      };
    }],
    ['team.manage.rename', ({ origin, result, metadata }) => {
      if (origin !== 'modal' || result !== 'success' || !metadata) return;
      const { oldName, newName, recruitment, recovered } = metadata;
      if (![oldName, newName].every((name) => typeof name === 'string' && normalizeTeamName(name)?.name === name) ||
          oldName === newName || !Object.hasOwn(recruitmentLabels, recruitment)) return;
      return { oldName, newName, recruitment, ...(recovered === true ? { recovered } : {}) };
    }],
    ...['recruitment', 'edit', 'expel', 'transfer', 'invalid'].map((kind) => [`team.manage.${kind}`, ({ origin, result, metadata }) => {
      if (!['slash_command', 'modal', 'button'].includes(origin) || !metadata) return;
      const { name, motive, reason, recruitment, operationId } = metadata;
      return {
        ...(typeof name === 'string' && normalizeTeamName(name)?.name === name ? { name } : {}),
        ...(kind === 'expel' && result === 'success' && cleanMotive(motive) ? { motive: cleanMotive(motive) } : {}),
        ...(['open', 'closed'].includes(recruitment) ? { recruitment } : {}),
        ...(Object.hasOwn(managementMessages, reason) || Object.hasOwn(participationMessages, reason) || Object.hasOwn(creationMessages, reason) ? { reason } : {}),
        ...(isTeamId(operationId) ? { operationId } : {}),
      };
    }]),
    ...['send', 'delivery', 'accept', 'decline', 'expire', 'list'].map((kind) => [`team.invite.${kind}`, ({ origin, metadata }) => {
      if (!['button', 'slash_command'].includes(origin) || !metadata) return;
      const { inviteId, name, reason, operationId, count } = metadata;
      return {
        ...(isTeamId(inviteId) ? { inviteId } : {}),
        ...(isTeamId(operationId) ? { operationId } : {}),
        ...(typeof name === 'string' && normalizeTeamName(name)?.name === name ? { name } : {}),
        ...(typeof reason === 'string' && (Object.hasOwn(inviteMessages, reason) || Object.hasOwn(participationMessages, reason)) ? { reason } : {}),
        ...(Number.isSafeInteger(count) && count > 0 ? { count } : {}),
      };
    }]),
    ['team.join', participationMetadata],
    ['team.leave', participationMetadata],
    ['team.cooldown', participationMetadata],
    ['command.execute', (event) => {
      const { command, outcome } = event.metadata ?? {};
      if (event.origin !== 'slash_command' || !commandNames.has(command)) return;
      if (event.result === 'info' && command === 'admin painel publicar' && ['published', 'updated'].includes(outcome)) {
        return { command, outcome };
      }
      return { command };
    }],
    ['team_panel.button', (event) => {
      const buttonId = event.metadata?.buttonId;
      if (event.origin !== 'button' || !panelActions.has(buttonId)) return;
      if (buttonId === 'teams:browse' && event.metadata.navigation === true) {
        return { buttonId, navigation: true, ...(event.result === 'denied' ? { reason: 'invalid_pagination' } : {}) };
      }
      return { buttonId };
    }],
    ['team.create', ({ origin, result, metadata }) => {
      if (origin !== 'modal' || !metadata) return;
      if (result === 'success') {
        const { name, recruitment } = metadata;
        if (normalizeTeamName(name)?.name === name && typeof name === 'string' && Object.hasOwn(recruitmentLabels, recruitment)) {
          return { name, recruitment };
        }
      } else if (['denied', 'failure'].includes(result) && Object.hasOwn(creationMessages, metadata.reason)) {
        const { stage, uncertain, cleanupFailed } = metadata;
        return {
          reason: metadata.reason,
          ...(creationStages.has(stage) ? { stage } : {}),
          ...(typeof uncertain === 'boolean' ? { uncertain } : {}),
          ...(typeof cleanupFailed === 'boolean' ? { cleanupFailed } : {}),
        };
      }
    }],
  ]);
  const insert = database.prepare(`
    INSERT INTO audit_logs (
      id, occurred_at, guild_id, interaction_id, actor_user_id, channel_id, target_user_id,
      team_id, action, origin, result, reason, metadata
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (guild_id, interaction_id, action) DO NOTHING
  `);

  if (!logChannelId) {
    logger.warn('Canal de auditoria não configurado. Os registros serão gravados somente no SQLite.');
  }

  return async function recordAudit(event) {
    let record;
    try {
      const {
        interactionId, actorUserId = null, channelId = null, targetUserId = null,
        teamId = null, action, origin, result,
      } = event;
      // Cada ação projeta somente os metadados permitidos para ela.
      const metadata = actions.get(action)?.(event);
      if (event.guildId !== guildId || !isSnowflake(guildId) ||
          !isSnowflake(interactionId) ||
          (actorUserId !== null && !isSnowflake(actorUserId)) ||
          (channelId !== null && !isSnowflake(channelId)) ||
          (targetUserId !== null && !isSnowflake(targetUserId)) ||
          (teamId !== null && !(typeof teamId === 'string' && uuidPattern.test(teamId))) ||
          typeof result !== 'string' || !Object.hasOwn(summaries, result) || !metadata) {
        logger.warn('Evento de auditoria descartado por dados inválidos.');
        return;
      }

      record = {
        id: randomBytes(16).toString('base64url'),
        occurredAt: new Date().toISOString(),
        guildId, interactionId, actorUserId, channelId, targetUserId, teamId, action, origin, result,
        reason: metadata.reason ?? (action === 'team_panel.button' && result === 'denied' ? 'inactive_panel' : reasons[result]),
        metadata,
      };
      const { changes } = insert.run(
        record.id, record.occurredAt, record.guildId, record.interactionId, record.actorUserId,
        record.channelId, record.targetUserId, record.teamId, record.action, record.origin, record.result,
        record.reason, JSON.stringify(record.metadata),
      );
      if (changes === 0) return;
    } catch {
      logger.error('Falha ao gravar o evento de auditoria no SQLite.');
      return;
    }

    summaries[record.result]();
    if (!logChannelId) return;

    try {
      const signal = AbortSignal.timeout(5_000);
      const channel = await rest.get(Routes.channel(logChannelId), { signal });
      if (channel?.id !== logChannelId || channel.guild_id !== guildId || channel.type !== ChannelType.GuildText) {
        logger.warn('Canal de auditoria inválido para o servidor configurado. Registro preservado no SQLite.');
        return;
      }

      // O envio passa pela validação das permissões efetivas na API do Discord.
      const notifyAdmins = ['team.manage.expel', 'team.manage.rename'].includes(record.action) && record.result === 'success';
      if (notifyAdmins && !channel.permission_overwrites?.some(({ id, type, deny }) => id === guildId && type === OverwriteType.Role &&
          (BigInt(deny) & PermissionFlagsBits.ViewChannel) !== 0n)) {
        logger.warn('Canal privado de auditoria não confirmado. Ação registrada somente no SQLite.');
        return;
      }
      await rest.post(Routes.channelMessages(logChannelId), { body: auditLogMessage(record, notifyAdmins ? admins : []), signal });
    } catch {
      logger.warn('Canal de auditoria indisponível ou sem permissão de envio. Registro preservado no SQLite.');
    }
  };
}
