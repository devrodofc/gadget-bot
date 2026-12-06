import { MessageFlags } from 'discord.js';
import { creationMessages } from '../modules/teams/creation-rules.js';
import { auditSource, mutationAudit } from '../services/mutation-audit.js';
import { logger } from '../services/logger.js';
import { teamCreatedMessage } from '../templates/team-creation.js';

function readForm(fields) {
  const recruitment = fields.getStringSelectValues('recruitment');
  return {
    name: fields.getTextInputValue('name'),
    description: fields.fields.has('description') ? fields.getTextInputValue('description') : null,
    recruitment: recruitment.length === 1 ? recruitment[0] : null,
    roleIds: fields.fields.has('roles') ? fields.getStringSelectValues('roles') : [],
  };
}

export async function handleTeamCreation(interaction, { teamPanel, teamCreation }, recordAudit) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const source = auditSource(interaction, 'modal');
  const event = ({ result, reason, team, teamId, stage, uncertain, cleanupFailed }) => ({
    ...source, action: 'team.create', teamId: team?.id ?? teamId, result,
    metadata: team ? { name: team.name, recruitment: team.recruitment } : { reason, stage, uncertain, cleanupFailed },
  });
  const audit = mutationAudit(recordAudit, source, 'team.create', event);
  let operation;
  try {
    if (!interaction.isFromMessage() || !teamPanel?.isActive(interaction)) {
      operation = { result: 'denied', reason: 'inactive_panel' };
    } else {
      let draft;
      try {
        draft = readForm(interaction.fields);
      } catch {
        operation = { result: 'denied', reason: 'invalid_form' };
      }
      if (draft) operation = await teamCreation.create(interaction.guildId, interaction.user?.id, draft, audit);
    }
  } catch {
    operation = { result: 'failure', reason: 'execution_failed' };
  }

  const { result, reason, team } = operation;
  if (result === 'failure') logger.error('Falha na criação de uma equipe. Consulte a auditoria e o estado da criação no SQLite.');
  try {
    await recordAudit?.(event(operation));
  } catch {
    logger.error('Falha ao registrar a auditoria de criação da equipe.');
  }

  try {
    const message = team ? teamCreatedMessage(team) : creationMessages[reason];
    await interaction.editReply(message);
  } catch {
    logger.error('Falha ao enviar a resposta privada da criação de equipe.');
  }
}
