import { ApplicationCommandOptionType, MessageFlags } from 'discord.js';
import { TeamPanelError } from '../../modules/teams/panel.js';
import { logger } from '../../services/logger.js';

export const admin = {
  name: 'admin',
  description: 'Publica ou atualiza o painel de equipes no canal configurado.',
  category: 'admin',
  requiredPermissions: 0n,
  options: [{
    type: ApplicationCommandOptionType.SubcommandGroup,
    name: 'painel',
    description: 'Gerencia o painel de equipes.',
    options: [{
      type: ApplicationCommandOptionType.Subcommand,
      name: 'publicar',
      description: 'Publica ou atualiza o painel de equipes.',
    }],
  }],

  async execute(interaction, _commands, { teamPanel }) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    let publication;
    try {
      publication = await teamPanel.publish(interaction.guildId);
    } catch (error) {
      if (!(error instanceof TeamPanelError)) throw error;
      await interaction.editReply(error.message);
      return { result: 'failure' };
    }

    const updated = publication.outcome === 'updated';
    try {
      await interaction.editReply(updated ? 'Painel de equipes atualizado.' : 'Painel de equipes publicado.');
    } catch {
      logger.error('O painel foi salvo, mas a confirmação privada não foi entregue.');
    }
    return { result: 'info', outcome: publication.outcome };
  },
};
