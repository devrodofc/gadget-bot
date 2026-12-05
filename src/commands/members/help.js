import { ContainerBuilder, MessageFlags } from 'discord.js';
import { canUseCommand, categories } from '../permissions.js';

export const help = {
  name: 'help',
  description: 'Exibe os comandos disponíveis do bot GADGET.',
  category: 'members',
  requiredPermissions: 0n,

  async execute(interaction, commands) {
    const visibleCommands = commands.filter((command) =>
      canUseCommand(command, interaction.memberPermissions),
    );
    const container = new ContainerBuilder().addTextDisplayComponents((text) =>
      text.setContent('# Comandos da GADGET'),
    );

    for (const [category, label] of Object.entries(categories)) {
      const lines = visibleCommands
        .filter((command) => command.category === category)
        .map((command) => `**/${command.name}** — ${command.description}`);
      const section = lines.length > 0 ? lines.join('\n') : 'Nenhum comando disponível.';

      container.addTextDisplayComponents((text) =>
        text.setContent(`## ${label}\n${section}`),
      );
    }

    await interaction.reply({
      flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
      components: [container],
    });
  },
};
