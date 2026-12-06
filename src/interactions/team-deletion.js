import { auditSource, mutationAudit } from '../services/mutation-audit.js';
import { MessageFlags } from 'discord.js';
import { deletionMessages, deletionPrefix } from '../modules/teams/deletion-rules.js';
import { cleanMotive } from '../modules/teams/management.js';
import { isTeamId } from '../modules/teams/participation.js';
import { logger } from '../services/logger.js';
import { deletionConfirmation, deletionMessage } from '../templates/team-deletion.js';
import { createTeamConfirmations } from './team-confirmations.js';
import { isPrivateTeamMessage } from './team-participation.js';

export function createDeletionHandler({ deletion, recordAudit, now }) {
  const { remember, take } = createTeamConfirmations(now);

  function event(interaction, origin, operation, request = {}) {
    return {
      guildId: interaction.guildId, interactionId: interaction.id, channelId: interaction.channelId,
      actorUserId: interaction.user.id, teamId: operation.team?.id, action: 'team.delete', origin,
      result: operation.result ?? 'denied',
      metadata: { reason: operation.reason, name: operation.team?.name, motive: request.motive, mode: request.mode,
        affected: operation.occupied, recovery: operation.recovery, removed: operation.removed,
        remaining: operation.remaining, cancelled: operation.cancelled },
    };
  }

  const audit = (...args) => recordAudit?.(event(...args));

  async function open(interaction, mode, target, motive, origin) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const request = { guild: interaction.guildId, actor: interaction.user.id, mode, target, motive };
    let preview;
    try { preview = deletion.preview(request); }
    catch { preview = { reason: 'deletion_failed', result: 'failure' }; }
    if (preview.reason) {
      await audit(interaction, origin, preview, request);
      await interaction.editReply(deletionMessage('## Exclusão de equipe', deletionMessages[preview.reason]));
    } else {
      request.target = preview.team.id;
      const nonce = remember(interaction, { request, preview });
      await interaction.editReply(deletionConfirmation(preview, motive, nonce));
    }
    return { auditHandled: true };
  }

  async function invalid(interaction) {
    await interaction.reply({ content: deletionMessages.deletion_stale, flags: MessageFlags.Ephemeral });
    await audit(interaction, 'button', { reason: 'deletion_stale' });
  }

  return {
    command(interaction, mode) {
      return mode === 'admin'
        ? open(interaction, mode, interaction.options.getString('equipe', true),
          cleanMotive(interaction.options.getString('motivo', true)), 'slash_command')
        : open(interaction, mode, undefined, undefined, 'slash_command');
    },

    async autocomplete(interaction) {
      let results = [];
      try {
        const focused = interaction.options.getFocused(true);
        if (focused.name === 'equipe') results = deletion.autocomplete(interaction.guildId, interaction.user.id, focused.value);
      } catch { logger.warn('Não foi possível consultar equipes para a exclusão.'); }
      await interaction.respond(results);
    },

    async respond(interaction) {
      const [step, value, owner, extra] = interaction.customId.slice(deletionPrefix.length).split(':');
      if (step === 'open' && extra === undefined && isTeamId(value) && isPrivateTeamMessage(interaction, owner)) {
        await open(interaction, 'leader', value, undefined, 'button');
        return;
      }
      const entry = owner === undefined && ['confirm', 'cancel'].includes(step) &&
        take(interaction, value, ({ actor }) => isPrivateTeamMessage(interaction, actor));
      if (!entry) return invalid(interaction);

      await interaction.deferUpdate();
      const { request, preview } = entry;
      if (step === 'cancel') {
        await audit(interaction, 'button', { ...preview, result: 'info', cancelled: true }, request);
        await interaction.editReply(deletionMessage('## Exclusão cancelada'));
        return;
      }

      let operation;
      try {
        const journal = mutationAudit(recordAudit, auditSource(interaction, 'button'), 'team.delete',
          (result) => event(interaction, 'button', result, request));
        operation = await deletion.execute(request, preview, journal);
      } catch { operation = { team: preview.team, result: 'failure', reason: 'deletion_failed', recovery: preview.recovery }; }
      await audit(interaction, 'button', operation, request);
      if (operation.result === 'success') {
        await interaction.editReply(deletionMessage('## 🗑️ Equipe excluída',
          operation.recovery ? 'A exclusão pendente foi concluída.' : 'Os recursos e vínculos da equipe foram removidos.'));
      } else {
        const detail = deletionMessages[operation.reason];
        const reserved = typeof operation.remaining === 'number';
        await interaction.editReply(deletionMessage('## Exclusão de equipe',
          reserved ? `${detail} ${deletionMessages.deletion_review}` : detail));
      }
    },
  };
}
