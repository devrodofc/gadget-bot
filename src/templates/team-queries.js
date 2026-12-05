import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, channelMention, escapeMarkdown, roleMention, userMention } from 'discord.js';
import { isSnowflake } from '../config/env.js';
import { teamChannels } from '../modules/teams/creation-rules.js';

export const teamPagePrefix = 'teams:browse:page:';

function safeText(value, limit) {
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

function details(team, occupied, directory = false) {
  const roles = team.roleIds.filter(isSnowflake);
  const shown = roles.slice(0, directory ? 15 : 25).map(roleMention);
  const more = roles.length - shown.length;
  return [
    `**Recrutamento:** ${team.recruitment === 'open' ? '🟢 Aberto' : '🔴 Fechado'}`,
    `**Integrantes:** ${occupied}/${team.capacity}${occupied >= team.capacity ? ' · 🟠 Lotada' : ''}`,
    team.description && `**Descrição:** ${safeText(team.description, directory ? 180 : 1_000)}`,
    shown.length && `**Procurando:** ${shown.join(' ')}${more > 0 ? ` · +${more}` : ''}`,
  ].filter(Boolean);
}

export function myTeamMessage(team) {
  if (team.state !== 'active') {
    const box = container('# 👥 Minha equipe');
    const status = team.state === 'none'
      ? 'Você ainda não faz parte de uma equipe.\n\nUtilize a Central de Equipes para criar uma equipe ou procurar oportunidades de colaboração.'
      : 'Sua equipe ainda está em criação ou aguardando revisão.';
    return message(box.addTextDisplayComponents((text) => text.setContent(status)));
  }

  const box = container(`# 👥 ${safeText(team.name, 50)}`);
  const leader = isSnowflake(team.leader_id) ? userMention(team.leader_id) : 'Indisponível';
  box.addTextDisplayComponents((text) => text.setContent([
    `**Líder:** ${leader}`, ...details(team, team.memberIds.length),
  ].join('\n')));
  const members = [`👑 ${leader}`, ...team.memberIds.filter((id) => id !== team.leader_id && isSnowflake(id))
    .map((id) => `👤 ${userMention(id)}`)];
  section(box, `## Integrantes\n${members.slice(0, 50).join('\n')}${members.length > 50 ? '\n-# Lista limitada a 50 integrantes.' : ''}`);
  const links = teamChannels.flatMap(({ purpose }) => team.channels
    .filter((channel) => channel.purpose === purpose && isSnowflake(channel.channel_id))
    .map(({ channel_id }) => channelMention(channel_id)));
  section(box, `## Canais da equipe\n${links.join('\n') || 'Nenhum canal disponível.'}`);
  return message(box);
}

export function teamDirectoryMessage({ teams, total, pages, page }, userId) {
  const box = container('# 🔎 Equipes da GADGET');
  if (!total) return message(box.addTextDisplayComponents((text) => text.setContent('Nenhuma equipe ativa foi encontrada.')));

  box.addTextDisplayComponents((text) => text.setContent('Confira as equipes existentes na comunidade.'));
  for (const team of teams) section(box, [`## ${safeText(team.name, 100)}`, ...details(team, team.occupied, true)].join('\n'));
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
