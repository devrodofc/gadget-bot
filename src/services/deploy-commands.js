import { ApplicationCommandType, Routes } from 'discord.js';
import { requiredPermissionsFor } from '../commands/permissions.js';

export async function deployCommands(rest, { clientId, guildId }, commands) {
  const route = Routes.applicationGuildCommands(clientId, guildId);

  for (const command of commands) {
    const permissions = requiredPermissionsFor(command);
    await rest.post(route, {
      body: {
        type: ApplicationCommandType.ChatInput,
        name: command.name,
        description: command.description,
        default_member_permissions: permissions === 0n ? null : permissions.toString(),
      },
    });
  }
}
