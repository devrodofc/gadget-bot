import { ContainerBuilder, MessageFlags } from 'discord.js';
import { commandEntries } from '../command-paths.js';
import { canUseCommand, categories } from '../permissions.js';

export const help = {
  name: 'help',
  description: 'Exibe os comandos disponíveis do bot GADGET.',
  category: 'members',
  requiredPermissions: 0n,

  async execute(interaction, commands, { adminUserIds, teamInvites } = {}) {
    const visibleCommands = commands.filter((command) =>
      canUseCommand(command, interaction, adminUserIds, teamInvites),
    );
    const container = new ContainerBuilder().addTextDisplayComponents((text) =>
      text.setContent('# Comandos da GADGET'),
    );

    for (const [category, label] of Object.entries(categories)) {
      const lines = visibleCommands
        .filter((command) => command.category === category)
        .flatMap((command) => commandEntries(command))
        .map(({ path, description }) => `**/${path}** — ${description}`);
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
