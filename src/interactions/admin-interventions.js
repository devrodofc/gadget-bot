import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, userMention } from 'discord.js';
import { adminInterventionPrefix, interventionAudit, interventionKinds, interventionMessages } from '../modules/teams/admin-interventions.js';
import { cleanMotive } from '../modules/teams/management.js';
import { participationMessages } from '../modules/teams/participation.js';
import { formatTimestamp } from '../templates/brasilia-time.js';
import { managementMessage } from '../templates/team-management.js';
import { safeText } from '../templates/team-queries.js';
import { auditSource, mutationAudit } from '../services/mutation-audit.js';
import { createTeamConfirmations } from './team-confirmations.js';
import { isPrivateTeamMessage } from './team-participation.js';

const headings = { join: 'Adicionar integrante', leave: 'Remover integrante', reset: 'Resetar cooldown' };
const success = {
  join: '✅ Integrante adicionado administrativamente',
  leave: '🛡️ Integrante removido administrativamente',
  reset: '✅ Cooldown resetado',
};

function response(operation, request) {
  if (operation.result === 'success') {
    return managementMessage([
      `# ${success[request.kind]}`,
      operation.team && `**Equipe:** ${safeText(operation.team.name, 100)}`,
      `**Integrante:** ${userMention(request.user)}`,
      `**Administrador:** ${userMention(request.actor)}`,
      operation.team && `**Integrantes:** ${operation.occupied}/${operation.team.capacity}`,
      operation.successor && `**Novo líder:** ${userMention(operation.successor)}`,
      `**Motivo:** ${safeText(request.motive, 500)}`,
    ].filter(Boolean).join('\n'));
  }
  const message = interventionMessages[operation.reason] ?? participationMessages[operation.reason] ?? participationMessages.execution_failed;
  if (operation.currentTeam) return managementMessage(
    `O membro já pertence à equipe **${safeText(operation.currentTeam.name, 100)}**. Encerre esse vínculo antes de adicioná-lo.`);
  return managementMessage(operation.operationId && operation.reason === 'participation_review'
    ? `${message}\n\n**Operação para revisão:** ${operation.operationId}` : message);
}

export function createAdminInterventionHandler({ interventions, recordAudit, now }) {
  const { remember, take } = createTeamConfirmations(now);
  async function audit(interaction, request, operation, status, origin) {
    for (const event of interventionAudit(request, { interactionId: interaction.id, channelId: interaction.channelId, origin }, operation, status)) {
      await recordAudit?.(event);
    }
  }
  const identity = (interaction) => ({ actor: interaction.user.id, guild: interaction.guildId });

  return {
    async autocomplete(interaction) {
      const focused = interaction.options.getFocused(true);
      const { guild, actor } = identity(interaction);
      await interaction.respond(focused.name === 'equipe' ? interventions.autocomplete(guild, actor, focused.value) : []);
    },
    async command(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const kind = interventionKinds[interaction.options.getSubcommand()];
      const member = interaction.options.getUser('membro', kind !== 'leave');
      const memberId = kind === 'leave' ? interaction.options.getString('membro-id') ?? null : null;
      const request = { ...identity(interaction), kind,
        user: member && memberId !== null ? undefined : member?.id ?? memberId,
        teamId: kind !== 'reset' ? interaction.options.getString('equipe', true) : undefined,
        successor: kind === 'leave' ? interaction.options.getUser('novo-lider')?.id : undefined,
        motive: cleanMotive(interaction.options.getString('motivo', true)),
      };
      const preview = interventions.preview(request);
      if (preview.reason) {
        await audit(interaction, request, preview, undefined, 'slash_command');
        await interaction.editReply(response(preview, request));
      } else {
        const nonce = remember(interaction, { request, preview });
        const message = managementMessage([
          `# ⚠️ ${headings[kind]}`,
          preview.team && `**Equipe:** ${safeText(preview.team.name, 100)}`,
          `**Integrante:** ${userMention(request.user)}`,
          request.successor && `**Novo líder:** ${userMention(request.successor)}`,
          preview.cooldown && `**Término original:** ${formatTimestamp(preview.cooldown.expires_at)}`,
          kind === 'leave' && 'A remoção aplica 24 horas de restrição à entrada voluntária.',
          `**Motivo:** ${safeText(request.motive, 500)}`,
        ].filter(Boolean).join('\n'));
        message.components[0].addActionRowComponents(new ActionRowBuilder().addComponents(
          new ButtonBuilder().setLabel('Confirmar').setCustomId(`${adminInterventionPrefix}confirm:${nonce}`).setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setLabel('Cancelar').setCustomId(`${adminInterventionPrefix}cancel:${nonce}`).setStyle(ButtonStyle.Secondary),
        ));
        await interaction.editReply(message);
      }
      return { auditHandled: true };
    },

    async respond(interaction) {
      const [step, nonce, extra] = interaction.customId.slice(adminInterventionPrefix.length).split(':');
      const actor = identity(interaction);
      const allowed = interventions.allowed(actor.guild, actor.actor);
      const entry = allowed && extra === undefined && ['confirm', 'cancel'].includes(step) &&
        take(interaction, nonce, (request) => isPrivateTeamMessage(interaction, request.actor));
      if (!entry) {
        const operation = { reason: allowed ? 'stale_confirmation' : 'admin_denied' };
        await interaction.reply({ ...response(operation, actor), flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2 });
        await audit(interaction, actor, operation);
        return;
      }
      await interaction.deferUpdate();
      const { request, preview } = entry;
      if (step === 'cancel') {
        await audit(interaction, request, preview, 'cancelled');
        await interaction.editReply(managementMessage('## Operação cancelada'));
        return;
      }
      let operation;
      try {
        const source = auditSource(interaction, 'button', request.user);
        const journal = mutationAudit(recordAudit, source, `team.admin.${request.kind}`,
          (result) => interventionAudit(request, source, result));
        operation = await interventions.execute(request, preview, { interactionId: interaction.id, channelId: interaction.channelId }, journal);
      } catch {
        operation = { team: preview.team, result: 'failure', reason: 'execution_failed' };
      }
      await audit(interaction, request, operation);
      await interaction.editReply(response(operation, request));
    },
  };
}
