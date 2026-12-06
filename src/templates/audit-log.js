import { channelMention, ContainerBuilder, MessageFlags, userMention } from 'discord.js';
import { panelActions } from '../modules/teams/panel-actions.js';
import { creationMessages, recruitmentLabels } from '../modules/teams/creation-rules.js';
import { formatTimestamp } from './brasilia-time.js';
import { participationMessages } from '../modules/teams/participation.js';
import { cooldownLabels } from '../modules/teams/cooldowns.js';
import { inviteMessages } from '../modules/teams/invites.js';
import { interventionMessages } from '../modules/teams/admin-interventions.js';
import { deletionMessages } from '../modules/teams/deletion-rules.js';
import { managementMessages } from '../modules/teams/management.js';
import { reconciliationReasons, reconciliationTitles } from '../modules/teams/member-presence.js';
import { safeText } from './team-queries.js';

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

export function auditLogMessage(record, administrators = []) {
  const { title, color } = styles[record.result];
  const button = panelActions.get(record.metadata.buttonId);
  const created = record.action === 'team.create' && record.result === 'success';
  const participated = record.result === 'success' && participationTitles[record.action];
  const { cooldown, name, occupied, capacity } = record.metadata;
  const invitation = record.action.startsWith('team.invite.');
  const inviteTitle = record.result === 'success' || ['team.invite.expire', 'team.invite.delivery'].includes(record.action)
    ? inviteTitles[record.action] : undefined;
  const managementTitle = record.result === 'success' && ({
    'team.manage.recruitment': `✅ Recrutamento ${record.metadata.recruitment === 'open' ? 'aberto' : 'fechado'}`,
    'team.manage.rename': '📝 Equipe renomeada',
    'team.manage.edit': '✅ Informações da equipe alteradas',
    'team.manage.expel': '⚠️ Integrante expulso',
    'team.manage.transfer': '👑 Liderança transferida',
  })[record.action];
  const expelled = record.action === 'team.manage.expel' && record.result === 'success';
  const renamed = record.action === 'team.manage.rename' && record.result === 'success';
  const notices = administrators;
  const automatic = record.origin === 'automatic';
  const deletion = record.action === 'team.delete';
  const deletionTitle = deletion && (
    record.metadata.cancelled ? '↩️ Exclusão cancelada' :
      record.result === 'success' ? '🗑️ Equipe excluída' :
        record.metadata.remaining !== undefined ? '⚠️ Exclusão pendente de revisão' : title);
  const intervention = record.action.startsWith('team.admin.');
  const interventionTitle = ({
    'team.admin.join': '🛡️ Integrante adicionado administrativamente',
    'team.admin.leave': '🛡️ Integrante removido administrativamente',
    'team.admin.reset': '🛡️ Cooldown resetado',
    'team.admin.leadership': '🛡️ Liderança alterada administrativamente',
    'team.admin.cancelled': '↩️ Intervenção administrativa cancelada',
    'team.admin.recovered': '🛡️ Intervenção administrativa recuperada',
  })[record.action];
  const heading = created ? '✅ Equipe criada' : reconciliationTitles[record.action] || participated || inviteTitle || managementTitle || deletionTitle || interventionTitle || (button && record.result === 'success' ? '🔘 Botão acionado' : title);
  const details = [
    ['Responsável', record.actorUserId && userMention(record.actorUserId)],
    ['Nome anterior', renamed && safeText(record.metadata.oldName, 100)],
    ['Novo nome', renamed && safeText(record.metadata.newName, 100)],
    ['Canal', !deletion && !intervention && record.channelId && channelMention(record.channelId)],
    ['Comando', record.metadata.command && `/${record.metadata.command}`],
    ['Botão', record.metadata.navigation ? `${button?.label} (paginação)` : button?.label],
    ['Resultado', outcomes[record.metadata.outcome]],
    [invitation ? 'Convidado' : expelled || intervention ? 'Integrante' : record.action === 'team.manage.transfer' ? 'Novo líder' : 'Usuário afetado',
      record.targetUserId && (invitation || managementTitle || intervention || automatic ? userMention(record.targetUserId) : record.targetUserId)],
    ['Equipe', (created || participated || invitation || managementTitle || deletion || intervention || automatic) && name],
    ['Novo líder', (intervention || automatic) && record.metadata.successor && userMention(record.metadata.successor)],
    ['Canal', intervention && record.channelId && channelMention(record.channelId)],
    ['Ocupação', (intervention || automatic) && occupied !== undefined && capacity && `${occupied}/${capacity}`],
    ['Liderança', record.metadata.leadership === 'review' ? 'Em revisão' :
      record.metadata.leadership === 'registered' ? 'Líder registrado' :
        record.metadata.leadership === 'resolved' && 'Revisão encerrada'],
    ['Prazo para retorno', automatic && record.metadata.reviewUntil && formatTimestamp(record.metadata.reviewUntil)],
    ['Recuperação', automatic && record.metadata.source && (record.metadata.source === 'button' ? 'Atualizar acesso' : 'Automática')],
    ['Término', automatic && record.metadata.cooldownEnd && formatTimestamp(record.metadata.cooldownEnd)],
    ['Motivo', intervention && record.metadata.motive && safeText(record.metadata.motive, 500)],
    ['Cooldown', intervention && record.result === 'success' && record.metadata.kind === 'leave' && '24 horas'],
    ['Término original', intervention && record.metadata.kind === 'reset' && record.metadata.cooldownEnd &&
      formatTimestamp(record.metadata.cooldownEnd)],
    ['Convites expirados', record.metadata.count],
    ['Integrantes', participated && capacity && `${occupied}/${capacity}`],
    ['Integrantes afetados', deletion && record.metadata.affected],
    ['Canal', deletion && record.channelId && channelMention(record.channelId)],
    ['Exclusão', deletion && (record.metadata.mode === 'admin' ? 'Administrativa' : record.metadata.mode === 'leader' && 'Pelo líder')],
    ['Recuperação', deletion && record.metadata.recovery && 'Retomada administrativa'],
    ['Recursos', (deletion || automatic) && record.result === 'failure' && record.metadata.remaining !== undefined &&
      `${record.metadata.removed} confirmados · ${record.metadata.remaining} pendentes`],
    ['Recrutamento', (created || record.action === 'team.manage.edit') && recruitmentLabels[record.metadata.recruitment]],
    ['Recuperação', renamed && record.metadata.recovered && 'Retomada administrativa'],
    ['Equipe afetada', !renamed && !(created || ((participated || invitation || managementTitle || deletion || intervention || automatic) && name)) && record.teamId],
    ['Motivo informado', deletion && record.result !== 'success' && record.metadata.motive && safeText(record.metadata.motive, 500)],
    [intervention ? 'Resultado' : 'Motivo', (expelled || (deletion && record.result === 'success')) && record.metadata.motive ? safeText(record.metadata.motive, 500) : cooldown ? cooldownLabels[cooldown.reason] : reconciliationReasons[record.reason] ?? interventionMessages[record.reason] ?? deletionMessages[record.reason] ?? managementMessages[record.reason] ?? inviteMessages[record.reason] ?? reasons[record.reason] ?? participationMessages[record.reason] ?? creationMessages[record.reason]],
    ['Cooldown', expelled && '24 horas'],
    ['Administradores', notices.length && notices.map(userMention).join(' ')],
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
    allowed_mentions: { parse: [], users: notices, roles: [], replied_user: false },
    components: [container.toJSON()],
    nonce: record.id,
    enforce_nonce: true,
  };
}
