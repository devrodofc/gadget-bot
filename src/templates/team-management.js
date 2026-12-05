import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, LabelBuilder, MessageFlags, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, userMention } from 'discord.js';
import { descriptionLimit } from '../modules/teams/creation-rules.js';
import { managementPrefix } from '../modules/teams/management.js';
import { safeText } from './team-queries.js';

export function editTeamForm(snapshot, nonce) {
  const description = new TextInputBuilder().setCustomId('description').setStyle(TextInputStyle.Paragraph)
    .setRequired(false).setMaxLength(descriptionLimit);
  if (snapshot.team.description) description.setValue(snapshot.team.description);
  const modal = new ModalBuilder().setCustomId(`${managementPrefix}edit:${nonce}`).setTitle('Editar equipe')
    .addLabelComponents(new LabelBuilder().setLabel('Descrição').setTextInputComponent(description));
  if (snapshot.roles.length) {
    modal.addLabelComponents(new LabelBuilder().setLabel('Procurando integrantes').setStringSelectMenuComponent(
      new StringSelectMenuBuilder().setCustomId('roles').setRequired(false).setMinValues(0).setMaxValues(snapshot.roles.length)
        .addOptions(snapshot.roles.map(({ id, name }) => ({ value: id, label: name, default: snapshot.selected.includes(id) }))),
    ));
  }
  return modal;
}

export function managementMessage(content, confirmation) {
  const container = new ContainerBuilder().setAccentColor(0x1565c0)
    .addTextDisplayComponents((text) => text.setContent(content));
  if (confirmation) {
    const { nonce, kind } = confirmation;
    const expel = kind === 'expel';
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${managementPrefix}confirm:${nonce}`)
        .setLabel(expel ? 'Confirmar expulsão' : 'Confirmar transferência').setStyle(expel ? ButtonStyle.Danger : ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`${managementPrefix}cancel:${nonce}`).setLabel('Cancelar').setStyle(ButtonStyle.Secondary),
    ));
  }
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

export function managementConfirmation(entry, nonce) {
  const target = userMention(entry.target);
  const content = entry.kind === 'expel'
    ? `# ⚠️ Expulsar integrante\n\nVocê está prestes a remover ${target} da equipe.\n\n**Motivo:** ${safeText(entry.motive, 500)}\n\nO integrante perderá acesso aos canais e receberá uma restrição de entrada voluntária de 24 horas.`
    : `# 👑 Transferir liderança\n\n${target} se tornará o novo líder da equipe **${safeText(entry.team.name, 100)}**.\n\nVocê continuará na equipe como integrante comum.`;
  return managementMessage(content, { nonce, kind: entry.kind });
}
