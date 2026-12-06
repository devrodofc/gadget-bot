import { randomBytes } from 'node:crypto';
import { ChannelType, Routes } from 'discord.js';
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
import { channelPrivacyIssue, everyonePrivacyIssue } from './channel-privacy.js';
import { reconciliationReasons, reconciliationTitles } from '../modules/teams/member-presence.js';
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
const isAuditTimestamp = (date) => typeof date === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(date) && Number.isFinite(Date.parse(date));
const creationStages = new Set(['reserved', 'role', 'category', ...teamChannels.map(({ purpose }) => purpose), 'assign_role', 'finalize']);

function participationMetadata({ action, origin, result, metadata }) {
  if (origin !== 'button' || !metadata) return;
  const { reason, name, occupied, capacity, operationId, cooldown } = metadata;
  if (action === 'team.cooldown') {
    if (result !== 'success' || !cooldown || !Object.hasOwn(cooldownLabels, cooldown.reason)) return;
    const { started_at, expires_at } = cooldown;
    if (![started_at, expires_at].every(isAuditTimestamp)) return;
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

export function createAuditService(database, { rest, guildId, logChannelId, commands, adminUserIds = [], botUserId, everyonePermissions }) {
  const authorized = [...new Set(adminUserIds.filter(isSnowflake))];
  const admins = authorized.slice(0, 100);
  const commandNames = new Set(commands.flatMap((command) => commandEntries(command).map(({ path }) => path)));
  const actions = new Map([
    ...Object.keys(reconciliationTitles).map((action) => [action, ({ origin, result, metadata }) => {
      if (origin !== 'automatic' || result !== (action === 'team.reconcile.failure' ? 'failure' : 'success') || !metadata) return;
      const { name, occupied, capacity, leadership, reason, cooldownEnd, reviewUntil, successor, source, removed, remaining } = metadata;
      if (typeof name !== 'string' || normalizeTeamName(name)?.name !== name ||
          !Number.isSafeInteger(occupied) || occupied < 0 || !Number.isSafeInteger(capacity) || capacity < 1 ||
          !['registered', 'review', 'resolved'].includes(leadership) || !Object.hasOwn(reconciliationReasons, reason)) return;
      return { name, occupied, capacity, leadership, reason,
        ...(['team.reconcile.cooldown', 'team.reconcile.succession'].includes(action) && isAuditTimestamp(cooldownEnd) ? { cooldownEnd } : {}),
        ...(['team.reconcile.leader', 'team.reconcile.review'].includes(action) && isAuditTimestamp(reviewUntil) ? { reviewUntil } : {}),
        ...(action === 'team.reconcile.succession' && isSnowflake(successor) ? { successor } : {}),
        ...(['team.reconcile.recovered', 'team.reconcile.failure'].includes(action) && ['automatic', 'button'].includes(source) ? { source } : {}),
        ...(['team.reconcile.deleted', 'team.reconcile.failure'].includes(action) && [removed, remaining].every((n) =>
          Number.isSafeInteger(n) && n >= 0 && n <= teamChannels.length + 2) ? { removed, remaining } : {}) };
    }]),
    ['operation.intent', ({ origin, result, metadata }) => {
      if (['slash_command', 'modal', 'button'].includes(origin) && result === 'info' &&
          typeof metadata?.kind === 'string' && /^[a-z_.]{3,40}$/.test(metadata.kind)) return { kind: metadata.kind };
    }],
    ...['join', 'leave', 'reset', 'leadership', 'denied', 'failure', 'cancelled', 'recovered'].map((action) =>
      [`team.admin.${action}`, ({ origin, metadata }) => {
        if (!['button', 'slash_command'].includes(origin) || !metadata) return;
        const { kind, motive, name, capacity, occupied, reason, successor, cooldownEnd, operationId, status, leadership } = metadata;
        return {
          ...(['join', 'leave', 'reset'].includes(kind) ? { kind } : {}),
          ...(cleanMotive(motive) ? { motive: cleanMotive(motive) } : {}),
          ...(typeof name === 'string' && normalizeTeamName(name)?.name === name ? { name } : {}),
          ...(Number.isSafeInteger(capacity) && capacity > 0 ? { capacity } : {}),
          ...(Number.isSafeInteger(occupied) && occupied > 0 ? { occupied } : {}),
          ...(Object.hasOwn(interventionMessages, reason) || Object.hasOwn(participationMessages, reason) ? { reason } : {}),
          ...(isSnowflake(successor) ? { successor } : {}),
          ...(isAuditTimestamp(cooldownEnd) ? { cooldownEnd } : {}),
          ...(isTeamId(operationId) ? { operationId } : {}),
          ...(['cancelled', 'recovered'].includes(status) ? { status } : {}),
          ...(leadership === 'resolved' ? { leadership } : {}),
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
      return { command, ...(command === 'admin painel publicar' && event.metadata?.uncertain === true ? { uncertain: true } : {}) };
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
      team_id, action, origin, result, reason, metadata, operation_id, publication_pending, automatic_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (guild_id, interaction_id, action) DO NOTHING
    ON CONFLICT (guild_id, automatic_key, action) WHERE automatic_key IS NOT NULL DO NOTHING
  `);

  const insertIntent = database.prepare(`
    INSERT INTO audit_operation_intents
      (guild_id, interaction_id, operation_id, kind, actor_user_id, channel_id, target_user_id, team_id, started_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  if (!logChannelId) {
    logger.warn('Canal de auditoria não configurado. Os registros serão gravados somente no SQLite.');
  }

  const claim = database.prepare(`
    UPDATE audit_logs SET publication_pending = 0
    WHERE id = (SELECT id FROM audit_logs WHERE guild_id = ?
      AND ((? IS NOT NULL AND interaction_id = ?) OR (? IS NOT NULL AND automatic_key = ?))
      AND action = ? AND result = ? AND publication_pending = 1)
    RETURNING id, occurred_at AS occurredAt, guild_id AS guildId, interaction_id AS interactionId,
      actor_user_id AS actorUserId, channel_id AS channelId, target_user_id AS targetUserId, team_id AS teamId,
      action, origin, result, reason, metadata
  `);

  const automaticPending = database.prepare(`SELECT automatic_key, action, result FROM audit_logs
    WHERE guild_id = ? AND automatic_key IS NOT NULL AND publication_pending = 1 ORDER BY rowid`);

  function project(event) {
    const { interactionId = null, automaticKey = null, actorUserId = null, channelId = null, targetUserId = null, teamId = null,
      action, origin, result, operationId = null } = event;
    const metadata = actions.get(action)?.(event);
    const validIdentity = origin === 'automatic'
      ? interactionId === null && actorUserId === null && channelId === null && isSnowflake(targetUserId) && teamId !== null &&
        typeof automaticKey === 'string' && /^[a-f0-9]{64}$/.test(automaticKey)
      : automaticKey === null && isSnowflake(interactionId);
    if (event.guildId !== guildId || !isSnowflake(guildId) || !validIdentity ||
        (actorUserId !== null && !isSnowflake(actorUserId)) || (channelId !== null && !isSnowflake(channelId)) ||
        (targetUserId !== null && !isSnowflake(targetUserId)) ||
        (teamId !== null && !(typeof teamId === 'string' && uuidPattern.test(teamId))) ||
        (operationId !== null && !(typeof operationId === 'string' && /^[A-Za-z0-9_-]{17,64}$/.test(operationId))) ||
        typeof result !== 'string' || !Object.hasOwn(summaries, result) || !metadata) {
      throw new Error('Evento de auditoria inválido.');
    }
    return { interactionId, automaticKey, actorUserId, channelId, targetUserId, teamId, action, origin, result, operationId, metadata };
  }

  function persist(projected, publish = true) {
    const { interactionId, automaticKey, actorUserId, channelId, targetUserId, teamId, action, origin, result, operationId, metadata } = projected;
    if (action === 'operation.intent') {
      if (!database.isTransaction || !operationId) throw new Error('Intenção exige uma reserva transacional.');
      return insertIntent.run(guildId, interactionId, operationId, metadata.kind,
        actorUserId, channelId, targetUserId, teamId, new Date().toISOString()).changes;
    }
    const reason = metadata.reason ?? (action === 'team_panel.button' && result === 'denied' ? 'inactive_panel' : reasons[result]);
    const { changes } = insert.run(randomBytes(16).toString('base64url'), new Date().toISOString(), guildId,
      interactionId, actorUserId, channelId, targetUserId, teamId, action, origin, result, reason,
      JSON.stringify(metadata), operationId, publish ? 1 : 0, automaticKey);
    if (changes === 0 && automaticKey === null && database.isTransaction) throw new Error('Evento de auditoria já registrado.');
    return changes;
  }

  async function recordAudit(event) {
    let record;
    try {
      if (database.isTransaction) throw new Error('Publicação exige uma transação concluída.');
      const projected = project(event);
      const claimEvent = () => claimRecord(projected.interactionId, projected.automaticKey, projected.action, projected.result);
      record = claimEvent();
      if (!record) {
        if (!persist(projected)) return;
        record = claimEvent();
      }
      if (!record) return;
    } catch {
      logger.error('Falha ao gravar o evento de auditoria no SQLite.');
      return;
    }

    await publish(record);
  }

  function claimRecord(interactionId, automaticKey, action, result) {
    return claim.get(guildId, interactionId, interactionId, automaticKey, automaticKey, action, result);
  }

  async function publish(record) {
    record.metadata = JSON.parse(record.metadata);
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
      const notifyAdmins = ['team.reconcile.review', 'team.reconcile.failure', 'team.reconcile.succession',
        'team.reconcile.deleted'].includes(record.action) ||
        (record.result === 'success' && ['team.manage.expel', 'team.manage.rename'].includes(record.action));
      const issue = (everyonePermissions && everyonePrivacyIssue(await everyonePermissions(signal))) ??
        channelPrivacyIssue(channel, guildId, [...authorized, botUserId?.()].filter(isSnowflake));
      if (issue) {
        logger.warn(`Canal privado de auditoria não confirmado (${issue}). Ação registrada somente no SQLite.`);
        return;
      }
      await rest.post(Routes.channelMessages(logChannelId), { body: auditLogMessage(record, notifyAdmins ? admins : []), signal });
    } catch {
      logger.warn('Canal de auditoria indisponível ou sem permissão de envio. Registro preservado no SQLite.');
    }
  }
  recordAudit.flushAutomatic = async (canContinue) => {
    for (const { automatic_key, action, result } of automaticPending.all(guildId)) {
      if (!canContinue()) break;
      const record = claimRecord(null, automatic_key, action, result);
      if (record) await publish(record);
    }
  };
  recordAudit.persist = (event, publish) => {
    if (!database.isTransaction) throw new Error('Persistência de mutação exige transação SQLite.');
    return persist(project(event), publish);
  };
  recordAudit.local = (event) => {
    try { persist(project(event), false); }
    catch { logger.error('Falha ao gravar o evento de auditoria no SQLite.'); }
  };
  return recordAudit;
}
