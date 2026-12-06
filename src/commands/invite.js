import { ApplicationCommandOptionType, ChannelType, MessageFlags, Routes } from 'discord.js';
import { auditSource, mutationAudit } from '../services/mutation-audit.js';
import { isSnowflake } from '../config/env.js';
import { inviteMessages } from '../modules/teams/invites.js';
import { participationMessages } from '../modules/teams/participation.js';
import { invitationDM } from '../templates/team-invites.js';

const { Subcommand, User, String: Text } = ApplicationCommandOptionType;
const memberOption = { name: 'membro', type: User, description: 'Integrante da equipe.', required: true };

export const inviteCommand = {
  name: 'equipe', category: 'leaders', requiredPermissions: 0n, requiresTeamLeader: true,
  description: 'Comandos da equipe.',
  options: [{ name: 'convidar', type: ApplicationCommandOptionType.Subcommand, description: 'Convida um membro para sua equipe.',
    options: [{ name: 'membro', type: ApplicationCommandOptionType.User, description: 'Pessoa que receberá o convite.', required: true }] },
  { name: 'editar', type: Subcommand, description: 'Edita o nome, a descrição, o recrutamento e as funções procuradas.' },
  { name: 'expulsar', type: Subcommand, description: 'Remove um integrante da equipe.', options: [memberOption,
    { name: 'motivo', type: Text, description: 'Motivo da expulsão.', required: true, max_length: 250 }] },
  { name: 'transferir-lideranca', type: Subcommand, description: 'Transfere a liderança para outro integrante.', options: [memberOption] },
  { name: 'excluir', type: Subcommand, description: 'Exclui sua equipe quando você for o único integrante.' }],

  async execute(interaction, _commands, { teamInvites, inviteWriter, recordAudit, teamManagement, teamDeletion }) {
    if (interaction.options.getSubcommand() === 'excluir') return teamDeletion.command(interaction, 'leader');
    if (interaction.options.getSubcommand() !== 'convidar') return teamManagement.command(interaction);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const leader = interaction.user.id;
    const target = interaction.options.getUser('membro', true).id;
    const event = (action, result, issued, metadata = {}) => ({
      action, result, origin: 'slash_command', guildId: interaction.guildId, channelId: interaction.channelId,
      interactionId: interaction.id, actorUserId: leader, targetUserId: target, teamId: issued.team?.id,
      metadata: { inviteId: issued.id, name: issued.team?.name, ...metadata },
    });
    const audit = (...args) => recordAudit?.(event(...args));
    const source = auditSource(interaction, 'slash_command', target);
    const journal = mutationAudit(recordAudit, source, 'team.invite.send', (issued) => [
      ...(issued.expired ? [event('team.invite.expire', 'info', {}, { count: issued.expired })] : []),
      ...(!issued.reason ? [event('team.invite.send', 'success', issued)] : []),
    ]);
    const delivery = mutationAudit(recordAudit, source, 'team.invite.delivery');
    let issued;
    try { issued = await teamInvites.issue(leader, target, journal, delivery); }
    catch { issued = { reason: 'execution_failed' }; }
    if (issued.expired) await audit('team.invite.expire', 'info', {}, { count: issued.expired });
    if (issued.reason) {
      await audit('team.invite.send', issued.reason === 'execution_failed' ? 'failure' : 'denied', issued, { reason: issued.reason });
      await interaction.editReply(inviteMessages[issued.reason] ?? participationMessages[issued.reason]);
      return { auditHandled: true };
    }

    await audit('team.invite.send', 'success', issued);
    let delivered = false;
    try {
      const signal = AbortSignal.timeout(6_000);
      const dm = await inviteWriter.post(Routes.userChannels(), { body: { recipient_id: target }, signal });
      if (dm?.type !== ChannelType.DM || !isSnowflake(dm.id) || !dm.recipients?.some(({ id }) => id === target)) throw new Error('DM inválida');
      await inviteWriter.post(Routes.channelMessages(dm.id), { body: invitationDM(issued, interaction.guildId, teamInvites.panel()), signal });
      delivered = true;
    } catch {
      // A entrega pode ter ocorrido mesmo que o Discord não tenha devolvido a resposta.
    }
    const deliveryEvent = { ...event('team.invite.delivery', delivered ? 'success' : 'failure', issued), operationId: issued.id };
    if (delivered) recordAudit?.local?.(deliveryEvent);
    else await recordAudit?.(deliveryEvent);
    await interaction.editReply(delivered ? 'Convite registrado e enviado por mensagem privada.' :
      'Convite registrado. A entrega por mensagem privada não foi confirmada. O convite permanece disponível na Central de Equipes.');
    return { auditHandled: true };
  },
};
