import { MessageFlags } from 'discord.js';
import { inviteMessages } from '../modules/teams/invites.js';
import { isTeamId, participationMessages } from '../modules/teams/participation.js';
import { auditSource, mutationAudit } from '../services/mutation-audit.js';
import { logger } from '../services/logger.js';
import { invitationsMessage } from '../templates/team-invites.js';
import { myTeamMessage, participationMessage } from '../templates/team-queries.js';
import { isPrivateTeamMessage } from './team-participation.js';

function event(interaction, action, result, operation = {}, metadata = {}) {
  const { invite, team, teamId, reason, operationId } = operation;
  return { action: `team.invite.${action}`, result, origin: 'button', guildId: interaction.guildId,
    interactionId: interaction.id, channelId: interaction.channelId, actorUserId: interaction.user?.id,
    teamId: team?.id ?? invite?.team_id ?? teamId,
    metadata: { name: team?.name ?? invite?.name, reason, operationId, ...metadata },
  };
}

const audit = (interaction, recordAudit, ...args) => recordAudit?.(event(interaction, ...args));

export async function myTeamOrInvites(interaction, { teamQueries, teamInvites, leadership }, recordAudit, page = 0) {
  const userId = interaction.user.id;
  const team = await teamQueries.mine(userId);
  if (team.state !== 'none' || !teamInvites) {
    const version = team.leadership_review_at && team.leader_id === userId &&
      await leadership?.canRefresh(interaction.guildId, userId, team.id);
    return myTeamMessage(team, userId, version);
  }
  const journal = mutationAudit(recordAudit, auditSource(interaction, 'button'), 'team.invite.expire',
    ({ expired }) => event(interaction, 'expire', 'info', {}, { count: expired }));
  const list = await teamInvites.list(userId, page, journal);
  if (list.expired) await audit(interaction, recordAudit, 'expire', 'info', {}, { count: list.expired });
  return list.entries.length ? invitationsMessage(list, userId) : myTeamMessage(team, userId);
}

export async function handleInviteButton(interaction, context, recordAudit, prefix) {
  const [step, owner, value, extra] = interaction.customId.slice(prefix.length).split(':');
  const page = step === 'page';
  const method = step === 'decline' ? 'decline' : 'accept';
  if (extra !== undefined || !isPrivateTeamMessage(interaction, owner) ||
      !(page ? /^\d{1,9}$/.test(value ?? '') : ['accept', 'decline'].includes(step) && isTeamId(value))) {
    try {
      await interaction.reply({ content: inviteMessages.invite_invalid, flags: MessageFlags.Ephemeral });
    } finally {
      await audit(interaction, recordAudit, method, 'denied', { reason: 'invite_invalid' });
    }
    return;
  }

  if (page) {
    await interaction.deferUpdate();
    let message;
    try { message = await myTeamOrInvites(interaction, context, recordAudit, Number(value)); }
    catch {
      await audit(interaction, recordAudit, 'list', 'failure', { reason: 'execution_failed' });
      await interaction.followUp({ content: 'Não foi possível atualizar os convites.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.editReply(message);
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const journal = mutationAudit(recordAudit, auditSource(interaction, 'button'), `team.invite.${method}`,
    (outcome) => event(interaction, outcome.reason === 'invite_expired' ? 'expire' : method,
      outcome.result, outcome, { inviteId: value }));
  let operation;
  try {
    if (step === 'accept') operation = await context.participation.acceptInvite(interaction.guildId, owner, value, journal);
    else {
      const declined = context.teamInvites.decline(owner, value, journal);
      operation = { ...declined, result: declined.reason ? 'denied' : 'success' };
    }
  } catch {
    operation = { result: 'failure', reason: 'execution_failed' };
  }

  const action = operation.reason === 'invite_expired' ? 'expire' : method;
  await audit(interaction, recordAudit, action, operation.result, operation, { inviteId: value });
  if (operation.result !== 'success') {
    await interaction.editReply(inviteMessages[operation.reason] ?? participationMessages[operation.reason]);
  } else if (step === 'decline') {
    await interaction.editReply('Convite recusado.');
  } else {
    let channels = [];
    try { channels = await context.teamQueries.availableChannels(operation.team.id, operation.team.category_id); }
    catch { logger.warn('Não foi possível listar os canais após o aceite do convite.'); }
    await interaction.editReply(participationMessage(operation, 'join', channels));
  }
}
