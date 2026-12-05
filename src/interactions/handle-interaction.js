import { MessageFlags } from 'discord.js';
import { commandEntries } from '../commands/command-paths.js';
import { canUseCommand } from '../commands/permissions.js';
import { panelActions } from '../modules/teams/panel-actions.js';
import { logger } from '../services/logger.js';
import { teamFormId } from '../modules/teams/creation-rules.js';
import { handleTeamCreation } from './create-team.js';

export async function handleInteraction(interaction, guildId, commands, recordAudit, context = {}) {
  if (interaction.guildId !== guildId) return;

  if (interaction.isModalSubmit?.()) {
    if (interaction.customId === teamFormId) await handleTeamCreation(interaction, context, recordAudit);
    return;
  }

  const isButton = interaction.isButton?.();
  let command;
  let commandPath;
  let button;
  if (isButton) {
    button = panelActions.get(interaction.customId);
    if (!button) {
      await interaction.reply({ content: 'Este botão não está disponível.', flags: MessageFlags.Ephemeral });
      return;
    }
  } else {
    if (!interaction.isChatInputCommand()) return;
    command = commands.find(({ name }) => name === interaction.commandName);
    if (!command) return;

    commandPath = [command.name, interaction.options?.getSubcommandGroup(false), interaction.options?.getSubcommand(false)]
      .filter(Boolean).join(' ');
    if (!commandEntries(command).some(({ path }) => path === commandPath)) {
      await interaction.reply({ content: 'Este comando não está disponível.', flags: MessageFlags.Ephemeral });
      return;
    }
  }

  let result = 'failure';
  let outcome;
  try {
    const allowed = isButton
      ? context.teamPanel?.isActive(interaction)
      : canUseCommand(command, interaction, context.adminUserIds);
    if (!allowed) {
      result = 'denied';
      await interaction.reply({
        content: isButton ? 'Este painel de equipes não está ativo.' : 'Você não tem permissão para usar este comando.',
        flags: MessageFlags.Ephemeral,
      });
    } else if (isButton) {
      if (interaction.customId === 'teams:create') await context.teamCreation.openForm(interaction);
      else await interaction.reply({ content: button.response, flags: MessageFlags.Ephemeral });
      result = 'success';
    } else {
      const operation = await command.execute(interaction, commands, context);
      result = operation?.result ?? 'success';
      outcome = operation?.outcome;
    }
  } catch {
    // Erros do Discord podem conter a URL da interação com seu token.
    if (result === 'denied') logger.error('Falha ao enviar a resposta de autorização ao Discord.');
    else if (!recordAudit) logger.error('Falha ao processar um comando do Discord.');
    try {
      const content = isButton ? 'Não foi possível responder a este botão. Tente novamente.' :
        'Não foi possível executar este comando. Tente novamente.';
      if (!interaction.replied) {
        if (interaction.deferred) await interaction.editReply(content);
        else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
      }
    } catch {
      logger.error('Falha ao enviar a resposta de erro ao Discord.');
    }
  }

  await recordAudit?.({
    guildId: interaction.guildId,
    interactionId: interaction.id,
    actorUserId: interaction.user?.id,
    channelId: interaction.channelId,
    action: isButton ? 'team_panel.button' : 'command.execute',
    origin: isButton ? 'button' : 'slash_command',
    result,
    metadata: isButton ? { buttonId: interaction.customId } : { command: commandPath, outcome },
  });
}
