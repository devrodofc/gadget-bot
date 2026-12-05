import { ApplicationCommandOptionType, ChannelType, MessageFlags, Routes } from 'discord.js';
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
  { name: 'recrutamento', type: Subcommand, description: 'Altera o estado do recrutamento.', options: [
    { name: 'status', type: Text, description: 'Estado do recrutamento.', required: true,
      choices: [{ name: 'Aberto', value: 'open' }, { name: 'Fechado', value: 'closed' }] },
  ] },
  { name: 'editar', type: Subcommand, description: 'Edita as informações e funções procuradas.' },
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
    const audit = (action, result, issued, metadata = {}) => recordAudit?.({
      action, result, origin: 'slash_command', guildId: interaction.guildId, channelId: interaction.channelId,
      interactionId: interaction.id, actorUserId: leader, targetUserId: target, teamId: issued.team?.id,
      metadata: { inviteId: issued.id, name: issued.team?.name, ...metadata },
    });
    let issued;
    try { issued = await teamInvites.issue(leader, target); }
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
      await audit('team.invite.delivery', 'failure', issued);
    }
    await interaction.editReply(delivered ? 'Convite registrado e enviado por mensagem privada.' :
      'Convite registrado. A entrega por mensagem privada não foi confirmada. O convite permanece disponível na Central de Equipes.');
    return { auditHandled: true };
  },
};
