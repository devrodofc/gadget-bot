import { DiscordAPIError, RESTJSONErrorCodes, Routes } from 'discord.js';

export const isUnknownMember = (error) => error instanceof DiscordAPIError &&
  error.status === 404 && error.code === RESTJSONErrorCodes.UnknownMember;

export async function fetchGuildMember(rest, guildId, userId) {
  try {
    const member = await rest.get(Routes.guildMember(guildId, userId), { signal: AbortSignal.timeout(5_000) });
    if (member?.user?.id !== userId || !Array.isArray(member.roles)) throw new Error('Resposta de membro inválida.');
    return member;
  } catch (error) {
    if (isUnknownMember(error)) return null;
    throw error;
  }
}

export const reconciliationTitles = {
  'team.reconcile.departure': 'Integrante saiu do servidor',
  'team.reconcile.removal': 'Vínculo removido automaticamente',
  'team.reconcile.cooldown': 'Cooldown por saída do servidor aplicado',
  'team.reconcile.leader': 'Líder ausente',
  'team.reconcile.review': 'Equipe encaminhada para revisão administrativa',
  'team.reconcile.failure': 'Reconciliação requer revisão administrativa',
};

export const reconciliationReasons = {
  guild_departure: 'Saída do servidor confirmada',
  pending_operation: 'Operação pendente preservada. Confira a reserva antes de intervir.',
  presence_unknown: 'A API não permitiu confirmar a situação do integrante.',
  enrollment_unknown: 'O integrante está presente, mas seu ingresso no servidor ou seu cargo não corresponde ao vínculo.',
};
