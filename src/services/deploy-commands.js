import { ApplicationCommandType, Routes } from 'discord.js';

export async function deployCommands(rest, { clientId, guildId }, commands) {
  const route = Routes.applicationGuildCommands(clientId, guildId);

  for (const command of commands) {
    const permissions = command.requiredPermissions;
    await rest.post(route, {
      body: {
        type: ApplicationCommandType.ChatInput,
        name: command.name,
        description: command.description,
        ...(command.options ? { options: command.options } : {}),
        default_member_permissions: permissions === 0n ? null : permissions.toString(),
      },
    });
  }
}
