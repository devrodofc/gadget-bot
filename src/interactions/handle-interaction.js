import { MessageFlags } from 'discord.js';
import { commandEntries } from '../commands/command-paths.js';
import { canUseCommand } from '../commands/permissions.js';
import { panelActions } from '../modules/teams/panel-actions.js';
import { logger } from '../services/logger.js';
import { teamFormId } from '../modules/teams/creation-rules.js';
import { handleTeamCreation } from './create-team.js';
import { teamDirectoryMessage, teamPagePrefix } from '../templates/team-queries.js';
import { recoveryPrefix } from '../modules/teams/leadership-recovery.js';
import { isTeamId, participationPrefix } from '../modules/teams/participation.js';
import { isPrivateTeamMessage } from './team-participation.js';
import { invitePrefix } from '../modules/teams/invites.js';
import { handleInviteButton, myTeamOrInvites } from './team-invites.js';
import { managementPrefix } from '../modules/teams/management.js';
import { adminInterventionPrefix, interventionKinds } from '../modules/teams/admin-interventions.js';
import { deletionPrefix } from '../modules/teams/deletion-rules.js';

async function navigateTeams(interaction, teamQueries, recordAudit) {
  const [owner, value, extra] = interaction.customId.slice(teamPagePrefix.length).split(':');
  const page = Number(value);
  const allowed = extra === undefined && /^\d+$/.test(value ?? '') && Number.isSafeInteger(page) &&
    isPrivateTeamMessage(interaction, owner);

  let result = allowed ? 'failure' : 'denied';
  try {
    if (!allowed) {
      await interaction.reply({ content: 'Esta navegação não está disponível para você.', flags: MessageFlags.Ephemeral });
    } else {
      await interaction.deferUpdate();
      const directory = await teamQueries.browse(page, owner);
      await interaction.editReply(teamDirectoryMessage(directory, owner));
      result = 'success';
    }
  } catch {
    logger.error('Falha ao navegar na busca de equipes.');
    if (allowed && interaction.deferred) {
      try {
        await interaction.followUp({ content: 'Não foi possível atualizar a busca. Tente novamente.', flags: MessageFlags.Ephemeral });
      } catch {
        logger.error('Falha ao enviar a resposta de erro da busca.');
      }
    }
  }
  await recordAudit?.({
    guildId: interaction.guildId, interactionId: interaction.id, actorUserId: interaction.user?.id,
    channelId: interaction.channelId, action: 'team_panel.button', origin: 'button', result,
    metadata: { buttonId: 'teams:browse', navigation: true },
  });
}

export async function handleInteraction(interaction, guildId, commands, recordAudit, context = {}) {
  if (interaction.guildId !== guildId) return;

  if (interaction.isAutocomplete?.()) {
    const command = commands.find(({ name }) => name === 'admin');
    const subcommand = interaction.options.getSubcommand(false);
    if (interaction.commandName === 'admin' && command && interaction.options.getSubcommandGroup(false) === 'equipe' &&
        canUseCommand(command, interaction, context.adminUserIds, context.teamInvites)) {
      if (subcommand === 'excluir') return context.teamDeletion.autocomplete(interaction);
      if (['adicionar', 'remover'].includes(subcommand)) return context.teamInterventions.autocomplete(interaction);
    }
    await interaction.respond([]);
    return;
  }

  if (interaction.isModalSubmit?.()) {
    if (interaction.customId === teamFormId) await handleTeamCreation(interaction, context, recordAudit);
    else if (interaction.customId.startsWith(managementPrefix)) await context.teamManagement.respond(interaction, true);
    return;
  }

  const isButton = interaction.isButton?.();
  let command;
  let commandPath;
  let button;
  if (isButton) {
    if (interaction.customId.startsWith(recoveryPrefix)) {
      const [owner, teamId, version, extra] = interaction.customId.slice(recoveryPrefix.length).split(':');
      if (!context.leadership || extra !== undefined || !isPrivateTeamMessage(interaction, owner) ||
          !isTeamId(teamId) || !/^\d{1,15}$/.test(version ?? '')) {
        await interaction.reply({ content: 'Esta recuperação de acesso não está disponível para você.', flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const result = await context.leadership.refresh(guildId, owner, teamId, Number(version));
      const content = {
        success: 'Acesso à equipe recuperado. Abra Minha equipe para conferir.',
        denied: 'Esta recuperação de acesso não está mais disponível. Abra Minha equipe para conferir.',
        failure: 'O bot não conseguiu confirmar o acesso. Tente novamente em Minha equipe ou avise a administração.',
      }[result];
      await interaction.editReply({ content, allowedMentions: { parse: [] } });
      return;
    }
    if (interaction.customId.startsWith(adminInterventionPrefix)) {
      await context.teamInterventions.respond(interaction);
      return;
    }
    if (interaction.customId.startsWith(deletionPrefix)) {
      await context.teamDeletion.respond(interaction);
      return;
    }
    if (interaction.customId.startsWith(managementPrefix)) {
      await context.teamManagement.respond(interaction);
      return;
    }
    if (interaction.customId.startsWith(invitePrefix)) {
      await handleInviteButton(interaction, context, recordAudit, invitePrefix);
      return;
    }
    if (interaction.customId.startsWith(participationPrefix)) {
      await context.handleParticipation(interaction);
      return;
    }
    if (interaction.customId.startsWith(teamPagePrefix)) {
      await navigateTeams(interaction, context.teamQueries, recordAudit);
      return;
    }
    button = panelActions.get(interaction.customId);
    if (!button) {
      await interaction.reply({ content: 'Este botão não está disponível.', flags: MessageFlags.Ephemeral });
      return;
    }
  } else {
    if (!interaction.isChatInputCommand()) return;
    command = commands.find(({ name }) => name === interaction.commandName);
    if (!command) return;

    commandPath = [command.name, interaction.options?.getSubcommandGroup(false), interaction.options?.getSubcommand(false)]
      .filter(Boolean).join(' ');
    if (!commandEntries(command).some(({ path }) => path === commandPath)) {
      await interaction.reply({ content: 'Este comando não está disponível.', flags: MessageFlags.Ephemeral });
      return;
    }
  }

  let result = 'failure';
  let outcome;
  try {
    const allowed = isButton
      ? context.teamPanel?.isActive(interaction)
      : canUseCommand(command, interaction, context.adminUserIds, context.teamInvites);
    if (!allowed) {
      result = 'denied';
      await interaction.reply({
        content: isButton ? 'Este painel de equipes não está ativo.' : 'Você não tem permissão para usar este comando.',
        flags: MessageFlags.Ephemeral,
      });
    } else if (isButton) {
      if (interaction.customId === 'teams:create') {
        await context.teamCreation.openForm(interaction);
      } else {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const userId = interaction.user.id;
        const response = interaction.customId === 'teams:mine'
          ? await myTeamOrInvites(interaction, context, recordAudit)
          : teamDirectoryMessage(await context.teamQueries.browse(0, userId), userId);
        await interaction.editReply(response);
      }
      result = 'success';
    } else {
      const operation = await command.execute(interaction, commands, { ...context, recordAudit });
      if (operation?.auditHandled) return;
      result = operation?.result ?? 'success';
      outcome = operation?.outcome;
    }
  } catch {
    // Erros do Discord podem conter a URL da interação com seu token.
    if (result === 'denied') logger.error('Falha ao enviar a resposta de autorização ao Discord.');
    else if (!recordAudit) logger.error('Falha ao processar um comando do Discord.');
    try {
      const content = isButton ? 'Não foi possível responder a este botão. Tente novamente.' :
        'Não foi possível executar este comando. Tente novamente.';
      if (!interaction.replied) {
        if (interaction.deferred) await interaction.editReply(content);
        else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
      }
    } catch {
      logger.error('Falha ao enviar a resposta de erro ao Discord.');
    }
  }

  const adminKind = result === 'denied' && command?.name === 'admin'
    ? interventionKinds[commandPath.split(' ').at(-1)] : undefined;
  await recordAudit?.({
    guildId: interaction.guildId,
    interactionId: interaction.id,
    actorUserId: interaction.user?.id,
    channelId: interaction.channelId,
    action: adminKind ? 'team.admin.denied' : isButton ? 'team_panel.button' : 'command.execute',
    origin: isButton ? 'button' : 'slash_command',
    result,
    metadata: adminKind ? { kind: adminKind, reason: 'admin_denied' } :
      isButton ? { buttonId: interaction.customId } : { command: commandPath, outcome },
  });
}
