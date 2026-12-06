import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, channelMention, escapeMarkdown, roleMention, userMention } from 'discord.js';
import { isSnowflake } from '../config/env.js';
import { teamChannels } from '../modules/teams/creation-rules.js';
import { cooldownLabels } from '../modules/teams/cooldowns.js';
import { isTeamId, participationMessages, participationPrefix } from '../modules/teams/participation.js';
import { formatTimestamp } from './brasilia-time.js';
import { recoveryPrefix } from '../modules/teams/leadership-recovery.js';
import { deletionPrefix } from '../modules/teams/deletion-rules.js';

export const teamPagePrefix = 'teams:browse:page:';

export function safeText(value, limit) {
  const escaped = escapeMarkdown(value.replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/[<>@]/g, (char) => ({ '<': '＜', '>': '＞', '@': '＠' })[char]));
  if (escaped.length <= limit) return escaped;
  return `${escaped.slice(0, limit - 1).replace(/[\\\uD800-\uDBFF]+$/u, '')}…`;
}

function container(title) {
  return new ContainerBuilder().setAccentColor(0x1565c0).addTextDisplayComponents((text) => text.setContent(title));
}

function section(box, text) {
  box.addSeparatorComponents((separator) => separator.setDivider(true))
    .addTextDisplayComponents((builder) => builder.setContent(text));
}

function message(box) {
  return { flags: MessageFlags.IsComponentsV2, components: [box], allowedMentions: { parse: [] } };
}

function action(buttonLabel, customId, style, disabled = false) {
  return new ButtonBuilder().setLabel(buttonLabel).setCustomId(customId).setStyle(style).setDisabled(disabled);
}

function channelLinks(channels) {
  return teamChannels.flatMap(({ purpose }) => channels
    .filter((channel) => channel.purpose === purpose && isSnowflake(channel.channel_id))
    .map(({ channel_id }) => channelMention(channel_id)));
}

function remaining(until) {
  const seconds = Math.max(0, Math.ceil((Date.parse(until) - Date.now()) / 1_000));
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}min ${seconds % 60}s`;
}

function cooldownDetails(cooldown) {
  return [
    `**Motivo:** ${cooldownLabels[cooldown.reason] ?? 'Restrição à entrada voluntária'}`,
    `**Término:** ${formatTimestamp(cooldown.expires_at)}`,
    `**Tempo restante:** ${remaining(cooldown.expires_at)}`,
  ].join('\n');
}

function details(team, occupied, directory = false) {
  const roles = team.roleIds.filter(isSnowflake);
  const shown = roles.slice(0, directory ? 15 : 25).map(roleMention);
  const more = roles.length - shown.length;
  return [
    `**Recrutamento:** ${team.recruitment === 'open' ? '🟢 Aberto' : '🔴 Fechado'}`,
    `**Integrantes:** ${occupied}/${team.capacity}${occupied >= team.capacity ? ' · 🟠 Lotada' : ''}`,
    team.description && `**Descrição:** ${safeText(team.description, directory ? 132 : 1_000)}`,
    shown.length && `**Procurando:** ${shown.join(' ')}${more > 0 ? ` · +${more}` : ''}`,
  ].filter(Boolean);
}

export function myTeamMessage(team, userId, recoveryVersion) {
  if (team.state !== 'active') {
    const box = container('# 👥 Minha equipe');
    const status = team.state === 'none'
      ? 'Você ainda não faz parte de uma equipe.\n\nUtilize a Central de Equipes para criar uma equipe ou procurar oportunidades de colaboração.'
      : team.state === 'renaming' ? 'A renomeação da sua equipe está em andamento ou aguarda revisão administrativa.'
        : team.state === 'deleting' ? 'A exclusão da sua equipe está em andamento ou aguarda revisão administrativa.'
        : 'Sua equipe ainda está em criação ou aguardando revisão.';
    return message(box.addTextDisplayComponents((text) => text.setContent(status)));
  }

  const box = container(`# 👥 ${safeText(team.name, 50)}`);
  if (team.leadership_review_at) {
    const notice = team.leadership_returned_at || Number.isSafeInteger(recoveryVersion) ? 'Retorno do líder confirmado. A recuperação do acesso está pendente.'
      : team.leadership_abandoned ? 'A liderança está em revisão após a saída do líder único.'
        : team.leadership_review_until ? `A liderança está em revisão. **Prazo para retorno:** ${formatTimestamp(team.leadership_review_until)}.`
          : 'A liderança está em revisão. A equipe aguarda decisão da administração.';
    section(box, notice);
  }
  const leader = isSnowflake(team.leader_id) ? userMention(team.leader_id) : 'Indisponível';
  box.addTextDisplayComponents((text) => text.setContent([
    `**${team.leadership_review_at ? 'Líder registrado' : 'Líder'}:** ${leader}`, ...details(team, team.memberIds.length),
  ].join('\n')));
  const members = [`👑 ${leader}`, ...team.memberIds.filter((id) => id !== team.leader_id && isSnowflake(id))
    .map((id) => `👤 ${userMention(id)}`)];
  section(box, `## Integrantes\n${members.slice(0, 50).join('\n')}${members.length > 50 ? '\n-# Lista limitada a 50 integrantes.' : ''}`);
  const links = channelLinks(team.channels);
  section(box, `## Canais da equipe\n${links.join('\n') || 'Nenhum canal disponível.'}`);
  if (userId === team.leader_id && Number.isSafeInteger(recoveryVersion)) {
    box.addActionRowComponents(new ActionRowBuilder().addComponents(
      action('🔄 Atualizar acesso', `${recoveryPrefix}${userId}:${team.id}:${recoveryVersion}`, ButtonStyle.Secondary),
    ));
  }
  if (userId === team.leader_id && !team.leadership_review_at) {
    if (isSnowflake(userId) && isTeamId(team.id) && team.memberIds.length === 1) {
      box.addActionRowComponents(new ActionRowBuilder().addComponents(
        action('Excluir equipe', `${deletionPrefix}open:${team.id}:${userId}`, ButtonStyle.Danger, team.deletionBlocked),
      ));
    } else {
      section(box, participationMessages.leader_cannot_leave);
    }
  } else if (userId !== team.leader_id && isSnowflake(userId) && isTeamId(team.id)) {
    if (team.participationPending) section(box, participationMessages.participation_pending);
    box.addActionRowComponents(new ActionRowBuilder().addComponents(
      action('Sair da equipe', `${participationPrefix}leave:${userId}:${team.id}`, ButtonStyle.Danger, team.participationPending),
    ));
  }
  return message(box);
}

export function teamDirectoryMessage({ teams, total, pages, page, viewer }, userId) {
  const box = container('# 🔎 Equipes da GADGET');
  const unavailable = viewer?.pending ? participationMessages.participation_pending : viewer?.member ? participationMessages.already_member :
    viewer?.cooldown ? cooldownDetails(viewer.cooldown) : null;
  if (unavailable) box.addTextDisplayComponents((text) => text.setContent(unavailable));
  if (!total) return message(box.addTextDisplayComponents((text) => text.setContent('Nenhuma equipe ativa foi encontrada.')));

  box.addTextDisplayComponents((text) => text.setContent('Confira as equipes existentes na comunidade.'));
  for (const team of teams) {
    const full = team.occupied + (team.reserved ?? 0) >= team.capacity;
    const lines = [`## ${safeText(team.name, 100)}`, ...details(team, team.occupied, true)];
    if (full && team.occupied < team.capacity) lines.push('🟠 Sem vagas livres. Há entradas pendentes.');
    section(box, lines.join('\n'));
    if (isSnowflake(userId) && isTeamId(team.id)) {
      box.addActionRowComponents(new ActionRowBuilder().addComponents(
        action('➕ Entrar na equipe', `${participationPrefix}join:${userId}:${team.id}`, ButtonStyle.Primary,
          Boolean(unavailable) || team.recruitment !== 'open' || full),
      ));
    }
  }
  section(box, `-# Página ${page + 1} de ${pages} • ${total} ${total === 1 ? 'equipe encontrada' : 'equipes encontradas'}`);
  if (pages > 1) {
    const button = (label, target, disabled) => new ButtonBuilder().setStyle(ButtonStyle.Secondary)
      .setLabel(label).setCustomId(`${teamPagePrefix}${userId}:${target}`).setDisabled(disabled);
    box.addActionRowComponents(new ActionRowBuilder().addComponents(
      button('◀ Anterior', Math.max(0, page - 1), page === 0), button('Próxima ▶', Math.min(pages - 1, page + 1), page === pages - 1),
    ));
  }
  return message(box);
}

export function leaveConfirmationMessage(userId, nonce) {
  const box = container('## Sair da equipe?');
  box.addTextDisplayComponents((text) => text.setContent('Ao confirmar, você perde o acesso da equipe e fica 24 horas sem poder entrar voluntariamente em outra equipe.'));
  box.addActionRowComponents(new ActionRowBuilder().addComponents(
    action('Confirmar saída', `${participationPrefix}confirm:${userId}:${nonce}`, ButtonStyle.Danger),
    action('Cancelar', `${participationPrefix}cancel:${userId}:${nonce}`, ButtonStyle.Secondary),
  ));
  return message(box);
}

export function participationMessage(operation, kind, channels = []) {
  if (operation.result !== 'success') {
    const box = container('## Participação em equipes');
    box.addTextDisplayComponents((text) => text.setContent(participationMessages[operation.reason] ?? participationMessages.execution_failed));
    if (operation.cooldown) section(box, cooldownDetails(operation.cooldown));
    return message(box);
  }

  const box = container(kind === 'join' ? '## ✅ Você entrou na equipe!' : '## ✅ Você saiu da equipe!');
  const { team, occupied, cooldown } = operation;
  const lines = [`**Equipe:** ${safeText(team.name, 100)}`, `**Integrantes:** ${occupied}/${team.capacity}`];
  if (kind === 'join' && isSnowflake(team.leader_id)) lines.splice(1, 0, `**Líder:** ${userMention(team.leader_id)}`);
  box.addTextDisplayComponents((text) => text.setContent(lines.join('\n')));
  if (kind === 'leave') section(box, cooldownDetails(cooldown));
  else {
    const links = channelLinks(channels);
    if (links.length) section(box, `## Seus canais\n${links.join('\n')}`);
  }
  return message(box);
}

export function leaveCancelledMessage() {
  return message(container('## Saída cancelada'));
}
