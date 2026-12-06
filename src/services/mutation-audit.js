// Os serviços de domínio chamam estes hooks de forma síncrona na própria transação.
export function mutationAudit(recordAudit, source, kind, events) {
  if (!recordAudit?.persist) return undefined;

  return {
    intent(operationId, teamId) {
      recordAudit.persist({
        ...source, action: 'operation.intent', result: 'info', operationId, teamId,
        metadata: { kind },
      }, false);
    },
    persist(outcome, operationId) {
      for (const event of [events(outcome)].flat().filter(Boolean)) {
        recordAudit.persist({ ...event, operationId });
      }
    },
  };
}

export function auditSource(interaction, origin, targetUserId) {
  return {
    guildId: interaction.guildId, interactionId: interaction.id, channelId: interaction.channelId,
    actorUserId: interaction.user.id, origin, targetUserId,
  };
}
