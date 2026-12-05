import { MessageFlags } from 'discord.js';
import { canUseCommand } from '../commands/permissions.js';

export async function handleInteraction(interaction, guildId, commands) {
  if (!interaction.isChatInputCommand() || interaction.guildId !== guildId) return;

  const command = commands.find(({ name }) => name === interaction.commandName);
  if (!command) return;

  try {
    if (!canUseCommand(command, interaction.memberPermissions)) {
      await interaction.reply({
        content: 'Você não tem permissão para usar este comando.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await command.execute(interaction, commands);
  } catch {
    // Erros do Discord podem conter a URL da interação com seu token.
    console.error('Falha ao processar um comando do Discord.');
    if (!interaction.replied && !interaction.deferred) {
      try {
        await interaction.reply({
          content: 'Não foi possível executar este comando. Tente novamente.',
          flags: MessageFlags.Ephemeral,
        });
      } catch {
        console.error('Falha ao enviar a resposta de erro ao Discord.');
      }
    }
  }
}
