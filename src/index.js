import { Client, Events, REST } from 'discord.js';
import { commands } from './commands/registry.js';
import { readConfig } from './config/env.js';
import { openDatabase } from './database/connection.js';
import { handleInteraction } from './interactions/handle-interaction.js';
import { createParticipationHandler } from './interactions/team-participation.js';
import { createTeamPanelService } from './modules/teams/panel.js';
import { createTeamCreationService } from './modules/teams/creation.js';
import { createTeamQueries } from './modules/teams/queries.js';
import { createTeamParticipation } from './modules/teams/participation.js';
import { createTeamInvites } from './modules/teams/invites.js';
import { createTeamManagement } from './modules/teams/management.js';
import { createManagementHandler } from './interactions/team-management.js';
import { createAuditService } from './services/audit.js';
import { logger } from './services/logger.js';

const { token, guildId, logChannelId, adminUserIds, teamPanelChannelId, recruitmentRoleIds } = readConfig();
// O Gateway entrega INTERACTION_CREATE sem exigir intents.
const client = new Client({ intents: [], allowedMentions: { parse: [] } });
const pending = new Set();
let stopping = false;

const database = initializeDatabase();
if (database) await start();

function initializeDatabase() {
  try {
    return openDatabase();
  } catch {
    logger.error('Falha ao inicializar o SQLite. Verifique o arquivo, as permissões e as migrações.');
    process.exitCode = 1;
  }
}

async function shutdown() {
  if (stopping) return;
  stopping = true;
  await Promise.allSettled(pending);

  try {
    await client.destroy();
    logger.info('Conexão com o Discord encerrada.');
  } catch {
    logger.error('Falha ao encerrar a conexão com o Discord.');
    process.exitCode = 1;
  }

  try {
    database.close();
    logger.info('Banco SQLite encerrado.');
  } catch {
    logger.error('Falha ao encerrar o banco SQLite.');
    process.exitCode = 1;
  }
}

async function start() {
  try {
    const recordAudit = createAuditService(database, { rest: client.rest, guildId, logChannelId, commands, adminUserIds });
    const publisher = new REST({ version: '10', retries: 0 }).setToken(token);
    const teamPanel = createTeamPanelService(database, { client, publisher, guildId, channelId: teamPanelChannelId });
    const teamCreation = createTeamCreationService(database, {
      rest: client.rest, writer: publisher, guildId, botUserId: () => client.user?.id, recruitmentRoleIds,
    });
    const teamQueries = createTeamQueries(database, { rest: client.rest, guildId });
    const participation = createTeamParticipation(database, { writer: publisher, guildId });
    const teamInvites = createTeamInvites(database, { rest: client.rest, guildId });
    const management = createTeamManagement(database, { rest: client.rest, guildId, recruitmentRoleIds });
    const teamManagement = createManagementHandler({ management, participation, recordAudit });
    const handleParticipation = createParticipationHandler({ participation, teamQueries, recordAudit });
    logger.info('Banco SQLite inicializado. Conectando ao Discord.');
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    client.once(Events.ClientReady, () => {
      if (!stopping) logger.info('Bot GADGET conectado ao Discord.');
    });
    client.on(Events.Error, () => logger.error('Erro no cliente Discord.'));
    client.on(Events.ShardError, () => logger.error('Erro na conexão com o Gateway do Discord.'));
    client.on(Events.ShardDisconnect, () => {
      if (stopping) return;
      logger.error('O Gateway do Discord encerrou a conexão sem possibilidade de reconexão.');
      process.exitCode = 1;
      void shutdown();
    });
    client.on(Events.InteractionCreate, (interaction) => {
      if (stopping) return;
      const task = handleInteraction(interaction, guildId, commands, recordAudit, {
        adminUserIds, teamPanel, teamCreation, teamQueries, handleParticipation, participation, teamInvites, inviteWriter: publisher, teamManagement,
      })
        .catch(() => logger.error('Falha operacional ao tratar uma interação.'))
        .finally(() => pending.delete(task));
      pending.add(task);
    });

    await client.login(token);
    if (stopping) await client.destroy();
  } catch {
    if (!stopping) {
      logger.error('Falha ao iniciar o bot. Verifique a configuração e a conexão.');
      process.exitCode = 1;
      await shutdown();
    }
  }
}
