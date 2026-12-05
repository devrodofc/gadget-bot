import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, channelMention, roleMention } from 'discord.js';
import { deletionPrefix } from '../modules/teams/deletion-rules.js';
import { safeText } from './team-queries.js';

const labels = {
  general: 'Texto · Geral', media: 'Texto · Mídias', planning: 'Texto · Planejamento', voice: 'Voz · Call',
  category: 'Categoria', role: 'Cargo',
};

export function deletionMessage(title, description, nonce) {
  const box = new ContainerBuilder().setAccentColor(0xc62828)
    .addTextDisplayComponents((text) => text.setContent(title));
  if (description) box.addTextDisplayComponents((text) => text.setContent(description));
  if (nonce) {
    box.addSeparatorComponents((separator) => separator.setDivider(true))
      .addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Confirmar exclusão').setCustomId(`${deletionPrefix}confirm:${nonce}`).setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setLabel('Cancelar').setCustomId(`${deletionPrefix}cancel:${nonce}`).setStyle(ButtonStyle.Secondary),
      ));
  }
  return { flags: MessageFlags.IsComponentsV2, components: [box], allowedMentions: { parse: [] } };
}

export function deletionConfirmation({ team, occupied, resources, recovery }, motive, nonce) {
  const lines = [
    recovery ? `Você está prestes a retomar a exclusão de **${safeText(team.name, 100)}**.` :
      `Você está prestes a excluir permanentemente a equipe **${safeText(team.name, 100)}**.`,
    `**Integrantes afetados:** ${occupied}`,
    motive && `**Motivo:** ${safeText(motive, 500)}`,
    '',
    '**Recursos:**',
    ...resources.map(({ kind, resource_id, removed_at }) => {
      const link = kind === 'role' ? roleMention(resource_id) : channelMention(resource_id);
      return `- ${labels[kind]} · ${removed_at ? 'remoção confirmada' : link} (${resource_id})`;
    }),
    '- Vínculos com os integrantes e convites da equipe',
    '',
    '**Esta ação não poderá ser desfeita.**',
  ].filter((line) => line !== undefined);
  return deletionMessage('# ⚠️ Excluir equipe', lines.join('\n'), nonce);
}
