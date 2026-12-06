import { REST, Routes } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { readConfig } from '../src/config/env.js';
import { openDatabase } from '../src/database/connection.js';
import { createTeamManagement, managementMessages } from '../src/modules/teams/management.js';
import { isTeamId } from '../src/modules/teams/participation.js';
import { renameAuditEvent } from '../src/modules/teams/rename.js';
import { createAuditService } from '../src/services/audit.js';
import { logger } from '../src/services/logger.js';

try {
  const [teamId, expectedGuild, extra] = process.argv.slice(2);
  const { token, clientId, guildId, logChannelId, adminUserIds, recruitmentRoleIds, teamPanelChannelId } = readConfig();
  if (extra !== undefined || !isTeamId(teamId) || expectedGuild !== guildId) {
    logger.error('Informe o ID interno da equipe e o ID do servidor de testes configurado.');
    process.exitCode = 1;
  } else {
    using db = openDatabase();
    const rest = new REST({ version: '10', retries: 0 }).setToken(token);
    const management = createTeamManagement(db, {
      guildId, rest, writer: rest, recruitmentRoleIds, botUserId: () => clientId,
      protectedChannelIds: [logChannelId, teamPanelChannelId],
    });
    const recordAudit = createAuditService(db, {
      rest, guildId, logChannelId, commands, adminUserIds, botUserId: () => clientId,
      everyonePermissions: async (signal) => (await rest.get(Routes.guildRoles(guildId), { signal }))
        .find(({ id }) => id === guildId)?.permissions,
    });
    const operation = await management.recoverRename(teamId, recordAudit);
    if (operation.reason) {
      logger.error(managementMessages[operation.reason]);
      process.exitCode = 1;
    } else {
      await recordAudit(renameAuditEvent(guildId, operation));
      logger.info('Renomeação concluída.');
    }
  }
} catch {
  logger.error('Falha operacional ao recuperar a renomeação.');
  process.exitCode = 1;
}
