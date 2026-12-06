import { REST, Routes } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { readConfig } from '../src/config/env.js';
import { openDatabase } from '../src/database/connection.js';
import { createAdminInterventions, interventionAudit, interventionMessages } from '../src/modules/teams/admin-interventions.js';
import { createTeamParticipation, isTeamId, participationMessages } from '../src/modules/teams/participation.js';
import { createAuditService } from '../src/services/audit.js';
import { logger } from '../src/services/logger.js';

try {
  const [operationId, expectedGuild, extra] = process.argv.slice(2);
  const { token, clientId, guildId, adminUserIds, recruitmentRoleIds, logChannelId } = readConfig();
  if (extra !== undefined || !isTeamId(operationId) || expectedGuild !== guildId) {
    logger.error('Informe o ID da operação e o ID do servidor de testes configurado.');
    process.exitCode = 1;
  } else {
    using db = openDatabase();
    const rest = new REST({ version: '10', retries: 0 }).setToken(token);
    const participation = createTeamParticipation(db, { guildId });
    const interventions = createAdminInterventions(db, { participation, guildId, adminUserIds, recruitmentRoleIds, rest });
    const recordAudit = createAuditService(db, {
      rest, guildId, logChannelId, commands, adminUserIds, botUserId: () => clientId,
      everyonePermissions: async (signal) => (await rest.get(Routes.guildRoles(guildId), { signal }))
        .find(({ id }) => id === guildId)?.permissions,
    });
    const operation = await interventions.recover(operationId, recordAudit);
    if (operation.result !== 'success') {
      logger.error(interventionMessages[operation.reason] ?? participationMessages[operation.reason]);
      process.exitCode = 1;
    } else {
      const { row } = operation;
      const request = { guild: guildId, actor: row.actor_id, user: row.user_id, kind: row.kind, motive: row.admin_motive };
      const source = { interactionId: row.admin_interaction_id, channelId: row.admin_channel_id };
      for (const event of interventionAudit(request, source, operation, 'recovered')) await recordAudit(event);
      logger.info('Intervenção administrativa reconciliada.');
    }
  }
} catch {
  logger.error('Falha operacional ao reconciliar a intervenção.');
  process.exitCode = 1;
}
