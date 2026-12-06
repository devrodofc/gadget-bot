import { ApplicationCommandOptionType, MessageFlags } from 'discord.js';
import { TeamPanelError } from '../../modules/teams/panel.js';
import { auditSource, mutationAudit } from '../../services/mutation-audit.js';
import { logger } from '../../services/logger.js';

const { Subcommand, String: Text, User } = ApplicationCommandOptionType;
const teamOption = { type: Text, name: 'equipe', description: 'Equipe a gerenciar.', required: true, autocomplete: true };
const memberOption = { type: User, name: 'membro', description: 'Integrante afetado.', required: true };
const motiveOption = { type: Text, name: 'motivo', description: 'Motivo da intervenção.', required: true, max_length: 250 };

export const admin = {
  name: 'admin',
  description: 'Comandos administrativos da GADGET.',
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
  }, {
    type: ApplicationCommandOptionType.SubcommandGroup,
    name: 'equipe',
    description: 'Gerencia equipes da GADGET.',
    options: [{
      type: ApplicationCommandOptionType.Subcommand,
      name: 'excluir',
      description: 'Exclui administrativamente uma equipe e seus recursos.',
      options: [
        { type: ApplicationCommandOptionType.String, name: 'equipe', description: 'Equipe a excluir.', required: true, autocomplete: true },
        { type: ApplicationCommandOptionType.String, name: 'motivo', description: 'Motivo da exclusão.', required: true, max_length: 250 },
      ],
    }, {
      type: Subcommand, name: 'adicionar',
      description: 'Adiciona um integrante ignorando restrições de ingresso.',
      options: [teamOption, memberOption, motiveOption],
    }, {
      type: Subcommand, name: 'remover',
      description: 'Remove um integrante por menção ou ID, inclusive se estiver fora do servidor.',
      options: [teamOption, motiveOption, { ...memberOption, required: false },
        { type: Text, name: 'membro-id', description: 'ID Discord do integrante, em vez da menção.', min_length: 17, max_length: 20 },
        { type: User, name: 'novo-lider', description: 'Sucessor obrigatório ao remover o líder com outros integrantes.' }],
    }],
  }, {
    type: ApplicationCommandOptionType.SubcommandGroup, name: 'membro', description: 'Gerencia restrições de membros.',
    options: [{
      type: Subcommand, name: 'resetar-cooldown',
      description: 'Remove a restrição de entrada de 24 horas.',
      options: [memberOption, motiveOption],
    }],
  }],

  async execute(interaction, _commands, { teamPanel, teamDeletion, teamInterventions, recordAudit }) {
    const group = interaction.options?.getSubcommandGroup(false);
    if (group === 'equipe' && interaction.options.getSubcommand() === 'excluir') return teamDeletion.command(interaction, 'admin');
    if (group === 'equipe' || group === 'membro') return teamInterventions.command(interaction);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    let publication;
    try {
      const source = auditSource(interaction, 'slash_command');
      const audit = mutationAudit(recordAudit, source, 'admin.panel.publish', (publication) => ({
        ...source, action: 'command.execute', result: publication.result ?? 'info',
        metadata: { command: 'admin painel publicar', outcome: publication.outcome, uncertain: publication.uncertain },
      }));
      publication = await teamPanel.publish(interaction.guildId, audit);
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
