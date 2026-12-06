import { Client, Events, GatewayIntentBits, Partials, REST, Status } from 'discord.js';
import { commands } from './commands/registry.js';
import { readConfig } from './config/env.js';
import { openDatabase } from './database/connection.js';
import { handleInteraction } from './interactions/handle-interaction.js';
import { createParticipationHandler } from './interactions/team-participation.js';
import { createTeamPanelService } from './modules/teams/panel.js';
import { createTeamCreationService } from './modules/teams/creation.js';
import { createTeamQueries } from './modules/teams/queries.js';
import { createAdminInterventions } from './modules/teams/admin-interventions.js';
import { createAdminInterventionHandler } from './interactions/admin-interventions.js';
import { createTeamChannelPrivacy } from './modules/teams/channel-privacy.js';
import { createTeamParticipation } from './modules/teams/participation.js';
import { createTeamInvites } from './modules/teams/invites.js';
import { createTeamManagement } from './modules/teams/management.js';
import { createManagementHandler } from './interactions/team-management.js';
import { createTeamDeletion } from './modules/teams/deletion.js';
import { createDeletionHandler } from './interactions/team-deletion.js';
import { recoveryPrefix } from './modules/teams/leadership-recovery.js';
import { createMemberReconciliation } from './modules/teams/reconciliation.js';
import { createAuditService } from './services/audit.js';
import { logger } from './services/logger.js';

const { token, guildId, logChannelId, adminUserIds, teamPanelChannelId, recruitmentRoleIds } = readConfig();
// Guilds fornece a topologia dos canais, inclusive os canais ofuscados para o bot.
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
  partials: [Partials.GuildMember],
  allowedMentions: { parse: [] },
});
const pending = new Set();
let stopping = false;
let reconciliationTimer;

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
  clearInterval(reconciliationTimer);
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
    const everyonePermissions = () => {
      const guild = client.guilds.cache.get(guildId);
      if (guild?.available && guild.shard?.status === Status.Ready) return guild.roles.cache.get(guildId)?.permissions.bitfield;
    };
    const recordAudit = createAuditService(database, {
      rest: client.rest, guildId, logChannelId, commands, adminUserIds, botUserId: () => client.user?.id, everyonePermissions,
    });
    const publisher = new REST({ version: '10', retries: 0 }).setToken(token);
    const teamPanel = createTeamPanelService(database, { client, publisher, guildId, channelId: teamPanelChannelId });
    const gatewayChannels = () => {
      const guild = client.guilds.cache.get(guildId);
      if (client.isReady() && guild?.available && guild.shard?.status === Status.Ready) return [...guild.channels.cache.values()];
    };
    const teamCreation = createTeamCreationService(database, {
      rest: client.rest, writer: publisher, guildId, botUserId: () => client.user?.id, recruitmentRoleIds, gatewayChannels,
    });
    const teamQueries = createTeamQueries(database, { rest: client.rest, guildId });
    const checkTeamPrivacy = createTeamChannelPrivacy(database, {
      rest: client.rest, guildId, botUserId: () => client.user?.id, everyonePermissions, gatewayChannels,
    });
    const available = () => {
      const guild = client.guilds.cache.get(guildId);
      return !stopping && client.isReady() && guild?.available && guild.shard?.status === Status.Ready;
    };
    const deletion = createTeamDeletion(database, {
      guildId, writer: publisher, adminUserIds, recruitmentRoleIds, botUserId: () => client.user?.id,
      protectedChannelIds: [teamPanelChannelId, logChannelId],
      gatewayChannels,
    });
    const reconciliation = createMemberReconciliation(database, {
      guildId, rest: client.rest, writer: publisher, recordAudit, checkTeamPrivacy, available, deletion,
      botUserId: () => client.user?.id, recruitmentRoleIds,
    });
    let reconciling = false;
    let scanRequested = false;
    let drainRequested = false;
    function scheduleReconciliation(scan = false) {
      if (!available()) return;
      scanRequested ||= scan;
      drainRequested = true;
      if (reconciling) return;
      reconciling = true;
      const task = (async () => {
        while (available() && drainRequested) {
          drainRequested = false;
          if (scanRequested) {
            scanRequested = false;
            await reconciliation.scan();
          }
          reconciliation.drain();
          await reconciliation.leadership.processReviews();
          await reconciliation.publish();
        }
      })().catch(() => logger.error('Falha operacional na reconciliação de integrantes.'))
        .finally(() => {
          reconciling = false;
          pending.delete(task);
          if (drainRequested) scheduleReconciliation();
        });
      pending.add(task);
    }
    const participation = createTeamParticipation(database, { writer: publisher, guildId, checkTeamPrivacy });
    const interventions = createAdminInterventions(database, { participation, guildId, adminUserIds, rest: client.rest,
      botUserId: () => client.user?.id, recruitmentRoleIds });
    const teamInterventions = createAdminInterventionHandler({ interventions, recordAudit });
    const teamInvites = createTeamInvites(database, { rest: client.rest, guildId });
    const management = createTeamManagement(database, {
      rest: client.rest, writer: publisher, guildId, recruitmentRoleIds, botUserId: () => client.user?.id,
      protectedChannelIds: [logChannelId, teamPanelChannelId],
    });
    const teamManagement = createManagementHandler({ management, participation, recordAudit });
    const teamDeletion = createDeletionHandler({ deletion, recordAudit });
    const handleParticipation = createParticipationHandler({ participation, teamQueries, recordAudit });
    logger.info('Banco SQLite inicializado. Conectando ao Discord.');
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    client.once(Events.ClientReady, () => {
      if (!stopping) logger.info('Bot GADGET conectado ao Discord.');
      scheduleReconciliation(true);
    });
    for (const event of [Events.GuildAvailable, Events.GuildCreate]) {
      client.on(event, (guild) => {
        if (guild.id === guildId) scheduleReconciliation(true);
      });
    }
    reconciliationTimer = setInterval(() => scheduleReconciliation(), 30_000);
    client.on(Events.GuildMemberAdd, (member) => {
      if (stopping || member.guild.id !== guildId || member.user.bot) return;
      try {
        reconciliation.leadership.confirmReturn(member.guild.id, member.id, member.joinedTimestamp);
        scheduleReconciliation();
      } catch {
        logger.error('Falha ao registrar retorno de líder. Solicitando verificação do servidor.');
        scheduleReconciliation(true);
      }
    });
    client.on(Events.GuildMemberRemove, (member) => {
      if (stopping || member.guild.id !== guildId || member.id === client.user?.id) return;
      try {
        reconciliation.memberRemoved(member.guild.id, member.id, member.joinedTimestamp);
        scheduleReconciliation();
      } catch {
        logger.error('Falha ao registrar saída de integrante. Solicitando verificação do servidor.');
        scheduleReconciliation(true);
      }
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
        adminUserIds, teamPanel, teamCreation, teamQueries, handleParticipation, participation, teamInvites, inviteWriter: publisher, teamManagement, teamDeletion, teamInterventions, leadership: reconciliation.leadership,
      })
        .catch(() => logger.error('Falha operacional ao tratar uma interação.'))
        .finally(() => {
          pending.delete(task);
          if (!stopping && interaction.guildId === guildId &&
              (reconciliation.hasDeferred() || interaction.customId?.startsWith(recoveryPrefix))) scheduleReconciliation();
        });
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
