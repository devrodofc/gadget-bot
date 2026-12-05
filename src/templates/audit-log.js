import { channelMention, ContainerBuilder, MessageFlags, userMention } from 'discord.js';
import { panelActions } from '../modules/teams/panel-actions.js';
import { creationMessages, recruitmentLabels } from '../modules/teams/creation-rules.js';
import { formatTimestamp } from './brasilia-time.js';
import { participationMessages } from '../modules/teams/participation.js';
import { cooldownLabels } from '../modules/teams/cooldowns.js';
import { inviteMessages } from '../modules/teams/invites.js';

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
const participationTitles = {
  'team.join': '✅ Integrante entrou na equipe',
  'team.leave': '✅ Integrante saiu da equipe',
  'team.cooldown': '⏳ Cooldown de participação aplicado',
};
const inviteTitles = {
  'team.invite.send': '✅ Convite enviado',
  'team.invite.delivery': '⚠️ Mensagem privada não confirmada',
  'team.invite.accept': '✅ Convite aceito',
  'team.invite.decline': '✅ Convite recusado',
  'team.invite.expire': '⌛ Convite expirado',
};

export function auditLogMessage(record) {
  const { title, color } = styles[record.result];
  const button = panelActions.get(record.metadata.buttonId);
  const created = record.action === 'team.create' && record.result === 'success';
  const participated = record.result === 'success' && participationTitles[record.action];
  const { cooldown, name, occupied, capacity } = record.metadata;
  const invitation = record.action.startsWith('team.invite.');
  const inviteTitle = record.result === 'success' || ['team.invite.expire', 'team.invite.delivery'].includes(record.action)
    ? inviteTitles[record.action] : undefined;
  const heading = created ? '✅ Equipe criada' : participated || inviteTitle || (button && record.result === 'success' ? '🔘 Botão acionado' : title);
  const details = [
    ['Responsável', record.actorUserId && userMention(record.actorUserId)],
    ['Canal', record.channelId && channelMention(record.channelId)],
    ['Comando', record.metadata.command && `/${record.metadata.command}`],
    ['Botão', record.metadata.navigation ? `${button?.label} (paginação)` : button?.label],
    ['Resultado', outcomes[record.metadata.outcome]],
    [invitation ? 'Convidado' : 'Usuário afetado', record.targetUserId && (invitation ? userMention(record.targetUserId) : record.targetUserId)],
    ['Equipe', (created || participated || invitation) && name],
    ['Convites expirados', record.metadata.count],
    ['Integrantes', participated && capacity && `${occupied}/${capacity}`],
    ['Recrutamento', created && recruitmentLabels[record.metadata.recruitment]],
    ['Equipe afetada', !(created || ((participated || invitation) && name)) && record.teamId],
    ['Motivo', cooldown ? cooldownLabels[cooldown.reason] : inviteMessages[record.reason] ?? reasons[record.reason] ?? participationMessages[record.reason] ?? creationMessages[record.reason]],
    ['Término', cooldown && formatTimestamp(cooldown.expires_at)],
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
