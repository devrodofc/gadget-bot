import { randomUUID } from 'node:crypto';
import { MessageFlags } from 'discord.js';
import { isSnowflake } from '../config/env.js';
import { isTeamId, participationPrefix } from '../modules/teams/participation.js';
import { logger } from '../services/logger.js';
import { leaveCancelledMessage, leaveConfirmationMessage, participationMessage } from '../templates/team-queries.js';

const confirmationLifetime = 5 * 60 * 1000;

export function isPrivateTeamMessage(interaction, owner) {
  const source = interaction.message;
  const botId = interaction.client?.user?.id;
  return isSnowflake(owner) && owner === interaction.user?.id && isSnowflake(botId) && source?.author?.id === botId &&
    isSnowflake(interaction.channelId) && source.channelId === interaction.channelId && source.flags?.has(MessageFlags.Ephemeral);
}

export function createParticipationHandler({ participation, teamQueries, recordAudit }) {
  const confirmations = new Map();

  async function audit(interaction, kind, teamId, operation) {
    const { result, reason, team, occupied, cooldown, operationId } = operation;
    const event = {
      guildId: interaction.guildId, interactionId: interaction.id, actorUserId: interaction.user?.id,
      channelId: interaction.channelId, origin: 'button', teamId, result,
      metadata: { reason, name: team?.name, occupied, capacity: team?.capacity, operationId },
    };
    await recordAudit?.({ ...event, action: `team.${kind}` });
    if (result === 'success' && cooldown) {
      await recordAudit?.({ ...event, action: 'team.cooldown', metadata: { ...event.metadata, cooldown } });
    }
  }

  return async function handleParticipation(interaction) {
    const [step, owner, target, extra] = interaction.customId.slice(participationPrefix.length).split(':');
    const kind = step === 'join' ? 'join' : 'leave';
    const sourceAllowed = extra === undefined && ['join', 'leave', 'confirm', 'cancel'].includes(step) &&
      isTeamId(target) && isPrivateTeamMessage(interaction, owner);
    if (!sourceAllowed) {
      const operation = { result: 'denied', reason: 'invalid_participant' };
      await audit(interaction, kind, undefined, operation);
      const payload = participationMessage(operation, kind);
      await interaction.reply({ ...payload, flags: payload.flags | MessageFlags.Ephemeral });
      return;
    }

    const key = `${interaction.guildId}:${owner}`;
    const now = Date.now();
    for (const [account, entry] of confirmations) if (entry.expiresAt <= now) confirmations.delete(account);
    const isConfirmation = step === 'confirm' || step === 'cancel';
    const saved = isConfirmation ? confirmations.get(key) : undefined;
    const confirmed = saved?.nonce === target && saved.channelId === interaction.channelId;
    if (confirmed) confirmations.delete(key);

    const teamId = isConfirmation ? (confirmed ? saved.teamId : undefined) : target;
    try {
      if (isConfirmation && !confirmed) {
        await audit(interaction, 'leave', undefined, { result: 'denied', reason: 'stale_confirmation' });
        const payload = participationMessage({ result: 'denied', reason: 'stale_confirmation' }, kind);
        await interaction.reply({ ...payload, flags: payload.flags | MessageFlags.Ephemeral });
        return;
      }

      if (isConfirmation) await interaction.deferUpdate();
      else await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      if (step === 'cancel') {
        await interaction.editReply(leaveCancelledMessage());
        return;
      }

      let operation;
      try {
        if (step === 'leave') {
          const preview = participation.previewLeave(interaction.guildId, owner, teamId);
          if (!preview.reason) {
            const nonce = randomUUID();
            confirmations.set(key, { nonce, teamId, joinedAt: preview.joinedAt, channelId: interaction.channelId, expiresAt: now + confirmationLifetime });
            await interaction.editReply(leaveConfirmationMessage(owner, nonce));
            return;
          }
          operation = { result: 'denied', reason: preview.reason };
        } else if (kind === 'join') {
          operation = await participation.join(interaction.guildId, owner, teamId);
        } else {
          operation = await participation.leave(interaction.guildId, owner, teamId, saved.joinedAt);
        }
      } catch {
        logger.error('Falha operacional ao registrar participação em equipe.');
        operation = { result: 'failure', reason: 'execution_failed' };
      }

      await audit(interaction, kind, teamId, operation);
      let channels = [];
      if (kind === 'join' && operation.result === 'success') {
        try {
          channels = await teamQueries.availableChannels(teamId, operation.team.category_id);
        } catch {
          logger.warn('Não foi possível listar os canais após a entrada na equipe.');
        }
      }
      await interaction.editReply(participationMessage(operation, kind, channels));
    } catch {
      logger.error('Falha ao responder à interação de participação em equipe.');
    }
  };
}
