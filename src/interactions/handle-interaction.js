import { MessageFlags } from 'discord.js';
import { canUseCommand } from '../commands/permissions.js';
import { logger } from '../services/logger.js';

export async function handleInteraction(interaction, guildId, commands, recordAudit) {
  if (!interaction.isChatInputCommand() || interaction.guildId !== guildId) return;

  const command = commands.find(({ name }) => name === interaction.commandName);
  if (!command) return;

  let result = 'failure';
  try {
    if (!canUseCommand(command, interaction.memberPermissions)) {
      result = 'denied';
      await interaction.reply({
        content: 'Você não tem permissão para usar este comando.',
        flags: MessageFlags.Ephemeral,
      });
    } else {
      await command.execute(interaction, commands);
      result = 'success';
    }
  } catch {
    // Erros do Discord podem conter a URL da interação com seu token.
    if (result === 'denied') logger.error('Falha ao enviar a resposta de autorização ao Discord.');
    else if (!recordAudit) logger.error('Falha ao processar um comando do Discord.');
    if (!interaction.replied && !interaction.deferred) {
      try {
        await interaction.reply({
          content: 'Não foi possível executar este comando. Tente novamente.',
          flags: MessageFlags.Ephemeral,
        });
      } catch {
        logger.error('Falha ao enviar a resposta de erro ao Discord.');
      }
    }
  }

  await recordAudit?.({
    guildId: interaction.guildId,
    interactionId: interaction.id,
    actorUserId: interaction.user?.id,
    channelId: interaction.channelId,
    action: 'command.execute',
    origin: 'slash_command',
    result,
    metadata: { command: command.name },
  });
}
