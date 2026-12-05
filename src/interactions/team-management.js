import { randomUUID } from 'node:crypto';
import { MessageFlags } from 'discord.js';
import { cleanMotive, managementMessages, managementPrefix } from '../modules/teams/management.js';
import { isTeamId, participationMessages } from '../modules/teams/participation.js';
import { editTeamForm, managementConfirmation, managementMessage } from '../templates/team-management.js';
import { isPrivateTeamMessage } from './team-participation.js';
import { creationMessages } from '../modules/teams/creation-rules.js';

const success = {
  edit: 'Informações da equipe atualizadas.', expel: 'Integrante expulso. Restrição de entrada voluntária aplicada por 24 horas.',
  transfer: 'Liderança transferida. Você continua na equipe como integrante.',
};
const kinds = { recrutamento: 'recruitment', editar: 'edit', expulsar: 'expel', 'transferir-lideranca': 'transfer' };
const fallback = (reason) => managementMessages[reason] ?? participationMessages[reason] ?? creationMessages[reason] ?? participationMessages.execution_failed;

export function createManagementHandler({ management, participation, recordAudit }) {
  const requests = new Map();

  function remember(interaction, entry) {
    const now = Date.now();
    for (const [nonce, request] of requests) if (request.expires <= now) requests.delete(nonce);
    const nonce = randomUUID();
    requests.set(nonce, { ...entry, actor: interaction.user.id, guild: interaction.guildId,
      channel: interaction.channelId, expires: now + 300_000 });
    return nonce;
  }

  async function audit(interaction, kind, origin, operation, entry = {}) {
    const team = operation.team ?? entry.team;
    const event = { guildId: interaction.guildId, interactionId: interaction.id, channelId: interaction.channelId,
      actorUserId: interaction.user.id, targetUserId: entry.target, teamId: team?.id, origin,
      result: operation.result ?? (operation.reason ? 'denied' : 'success'),
      metadata: { reason: operation.reason, name: team?.name, motive: entry.motive,
        recruitment: operation.recruitment, cooldown: operation.cooldown, operationId: operation.operationId } };
    await recordAudit?.({ ...event, action: `team.manage.${kind}` });
    if (kind === 'expel' && event.result === 'success' && operation.cooldown) {
      await recordAudit?.({ ...event, action: 'team.cooldown' });
    }
  }

  return {
    async command(interaction) {
      const kind = kinds[interaction.options.getSubcommand()];
      const actor = interaction.user.id;
      const guild = interaction.guildId;
      let operation;
      let target;
      try {
        if (kind !== 'edit') await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        if (kind === 'recruitment') operation = management.recruitment(guild, actor, interaction.options.getString('status', true));
        else if (kind === 'edit') {
          const snapshot = await management.editSnapshot(guild, actor);
          if (!snapshot.reason) {
            const nonce = remember(interaction, { kind, team: snapshot.team, hasRoles: snapshot.roles.length > 0 });
            await interaction.showModal(editTeamForm(snapshot, nonce));
            return { auditHandled: true };
          }
          operation = snapshot;
        } else {
          target = interaction.options.getUser('membro', true).id;
          const motive = kind === 'expel' ? cleanMotive(interaction.options.getString('motivo', true)) : undefined;
          operation = kind === 'expel' && !motive ? { reason: 'invalid_motive' } : management.targetFor(guild, actor, target);
          if (!operation.reason) {
            const entry = { ...operation, kind, target, motive };
            const nonce = remember(interaction, entry);
            await interaction.editReply(managementConfirmation(entry, nonce));
            return { auditHandled: true };
          }
        }
      } catch { operation = { result: 'failure', reason: 'execution_failed' }; }
      await audit(interaction, kind, 'slash_command', operation, { target });
      const content = operation.reason ? fallback(operation.reason) :
        `Recrutamento ${operation.recruitment === 'open' ? 'aberto' : 'fechado'}.`;
      if (interaction.deferred) await interaction.editReply(content);
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
      return { auditHandled: true };
    },

    async respond(interaction, modal = false) {
      const [step, nonce, extra] = interaction.customId.slice(managementPrefix.length).split(':');
      const entry = isTeamId(nonce) && requests.get(nonce);
      const valid = extra === undefined && entry && entry.expires > Date.now() && entry.actor === interaction.user.id &&
        entry.guild === interaction.guildId && entry.channel === interaction.channelId &&
        (modal ? step === 'edit' && entry.kind === 'edit' : ['confirm', 'cancel'].includes(step) && entry.kind !== 'edit' && isPrivateTeamMessage(interaction, entry.actor));
      const origin = modal ? 'modal' : 'button';
      if (!valid) {
        await audit(interaction, 'invalid', origin, { reason: 'stale_management' });
        await interaction.reply({ content: managementMessages.stale_management, flags: MessageFlags.Ephemeral });
        return;
      }
      requests.delete(nonce);
      if (modal) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      else await interaction.deferUpdate();
      if (step === 'cancel') {
        await interaction.editReply(managementMessage('## Operação cancelada'));
        return;
      }
      let operation;
      const { guild, actor, target, team, kind, joinedAt } = entry;
      try {
        if (kind === 'edit') operation = await management.edit(guild, actor, team,
          interaction.fields.fields.has('description') ? interaction.fields.getTextInputValue('description') : null,
          entry.hasRoles && interaction.fields.fields.has('roles') ? interaction.fields.getStringSelectValues('roles') : []);
        else if (kind === 'transfer') operation = management.transfer(guild, actor, target, team, joinedAt);
        else operation = await participation.expel(guild, actor, target, team.id, team.leadership_version, joinedAt);
      } catch { operation = { result: 'failure', reason: 'execution_failed' }; }
      await audit(interaction, kind, origin, operation, entry);
      await interaction.editReply(managementMessage(operation.reason ? fallback(operation.reason) : success[kind]));
    },
  };
}
