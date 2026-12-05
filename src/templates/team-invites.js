import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, roleMention, userMention } from 'discord.js';
import { isSnowflake } from '../config/env.js';
import { invitePrefix } from '../modules/teams/invites.js';
import { safeText } from './team-queries.js';

const status = (recruitment) => recruitment === 'open' ? 'Aberto' : 'Fechado';
const text = (box, content) => box.addTextDisplayComponents((component) => component.setContent(content));
const box = (title) => text(new ContainerBuilder().setAccentColor(0x1565c0), title);
const message = (container) => ({ flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } });

export function invitationDM({ team, occupied }, guildId, panel) {
  const container = box('# 📨 Convite de equipe');
  text(container, `${userMention(team.leader_id)} convidou você para participar da equipe **${safeText(team.name, 100)}**.\n\n` +
    `**Integrantes:** ${occupied}/${team.capacity}\n**Recrutamento:** ${status(team.recruitment)}\n**Validade:** 48 horas\n\n` +
    'Acesse a Central de Equipes e clique em **Minha equipe** para visualizar e responder ao convite.');
  if (isSnowflake(panel?.channel_id) && isSnowflake(panel?.message_id)) {
    container.addActionRowComponents(new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link)
      .setLabel('Abrir Central de Equipes').setURL(`https://discord.com/channels/${guildId}/${panel.channel_id}/${panel.message_id}`)));
  }
  return { flags: MessageFlags.IsComponentsV2, components: [container.toJSON()], allowed_mentions: { parse: [] } };
}

export function invitationsMessage({ entries, page, pages }, userId) {
  const container = box('# 📨 Convites de equipe');
  const button = (label, kind, id, style, disabled = false) => new ButtonBuilder().setStyle(style).setLabel(label)
    .setCustomId(`${invitePrefix}${kind}:${userId}:${id}`).setDisabled(disabled);
  if (!entries.length) text(container, 'Você não tem convites pendentes.');
  for (const invite of entries) {
    container.addSeparatorComponents((separator) => separator.setDivider(true));
    const roles = invite.roleIds.filter(isSnowflake).map(roleMention);
    text(container, [`## ${safeText(invite.name, 100)}`, `**Líder:** ${userMention(invite.leader_id)}`,
      `**Integrantes:** ${invite.occupied}/${invite.capacity}`, `**Recrutamento:** ${status(invite.recruitment)}`,
      roles.length ? `**Procurando:** ${roles.join(' ')}` : null].filter(Boolean).join('\n'));
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      button('✅ Aceitar', 'accept', invite.id, ButtonStyle.Success), button('❌ Recusar', 'decline', invite.id, ButtonStyle.Danger),
    ));
  }
  if (pages > 1) {
    text(container, `-# Página ${page + 1} de ${pages}`);
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      button('◀ Anterior', 'page', Math.max(0, page - 1), ButtonStyle.Secondary, page === 0),
      button('Próxima ▶', 'page', Math.min(pages - 1, page + 1), ButtonStyle.Secondary, page === pages - 1),
    ));
  }
  return message(container);
}
