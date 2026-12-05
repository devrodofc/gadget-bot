import { channelMention, ContainerBuilder, MessageFlags, userMention } from 'discord.js';
import { panelActions } from '../modules/teams/panel-actions.js';
import { creationMessages, recruitmentLabels } from '../modules/teams/creation-rules.js';

const styles = {
  success: { title: '✅ Comando executado', color: 0x2e7d32 },
  denied: { title: '⚠️ Acesso negado', color: 0xf9a825 },
  failure: { title: '❌ Erro na execução', color: 0xc62828 },
  info: { title: '🛡️ Ação administrativa', color: 0x1565c0 },
};

const reasons = {
  missing_permission: 'Permissão insuficiente',
  execution_failed: 'Falha na execução',
  inactive_panel: 'Painel inativo',
  invalid_pagination: 'Navegação indisponível para o usuário',
};

const outcomes = { published: 'Painel publicado', updated: 'Painel atualizado' };

const dateTime = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function formatTimestamp(occurredAt) {
  const { day, month, year, hour, minute, second } = Object.fromEntries(
    dateTime.formatToParts(new Date(occurredAt)).map(({ type, value }) => [type, value]),
  );
  return `${day}/${month}/${year} às ${hour}:${minute}:${second} (BRT)`;
}

export function auditLogMessage(record) {
  const { title, color } = styles[record.result];
  const button = panelActions.get(record.metadata.buttonId);
  const created = record.action === 'team.create' && record.result === 'success';
  const heading = created ? '✅ Equipe criada' : button && record.result === 'success' ? '🔘 Botão acionado' : title;
  const details = [
    ['Responsável', record.actorUserId && userMention(record.actorUserId)],
    ['Canal', record.channelId && channelMention(record.channelId)],
    ['Comando', record.metadata.command && `/${record.metadata.command}`],
    ['Botão', record.metadata.navigation ? `${button?.label} (paginação)` : button?.label],
    ['Resultado', outcomes[record.metadata.outcome]],
    ['Usuário afetado', record.targetUserId],
    ['Equipe', created && record.metadata.name],
    ['Recrutamento', created && recruitmentLabels[record.metadata.recruitment]],
    ['Equipe afetada', !created && record.teamId],
    ['Motivo', reasons[record.reason] ?? creationMessages[record.reason]],
  ].filter(([, value]) => value)
    .map(([name, value]) => `**${name}:** ${value}`)
    .join('\n');

  const container = new ContainerBuilder()
    .setAccentColor(color)
    .addTextDisplayComponents((text) => text.setContent(`## ${heading}`));
  if (details) container.addTextDisplayComponents((text) => text.setContent(details));

  container.addSeparatorComponents((separator) => separator.setDivider(true))
    .addTextDisplayComponents((text) => text.setContent(formatTimestamp(record.occurredAt)));

  return {
    flags: MessageFlags.IsComponentsV2,
    allowed_mentions: { parse: [], users: [], roles: [], replied_user: false },
    components: [container.toJSON()],
    nonce: record.id,
    enforce_nonce: true,
  };
}
