import {
  channelMention, ContainerBuilder, LabelBuilder, MessageFlags, ModalBuilder, roleMention,
  StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, userMention,
} from 'discord.js';
import { descriptionLimit, nameLimits, recruitmentLabels, teamFormId } from '../modules/teams/creation-rules.js';

export function teamCreationForm(roles) {
  const modal = new ModalBuilder().setCustomId(teamFormId).setTitle('Criar equipe');
  modal.addLabelComponents(
    new LabelBuilder().setLabel('Nome da equipe').setTextInputComponent(
      new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(true)
        .setMinLength(nameLimits.min).setMaxLength(nameLimits.max),
    ),
    new LabelBuilder().setLabel('Descrição').setTextInputComponent(
      new TextInputBuilder().setCustomId('description').setStyle(TextInputStyle.Paragraph).setRequired(false)
        .setMaxLength(descriptionLimit),
    ),
    new LabelBuilder().setLabel('Recrutamento').setStringSelectMenuComponent(
      new StringSelectMenuBuilder().setCustomId('recruitment').setRequired(true).setMinValues(1).setMaxValues(1)
        .addOptions(Object.entries(recruitmentLabels).map(([value, label]) => ({ label, value }))),
    ),
  );

  if (roles.length) {
    modal.addLabelComponents(new LabelBuilder().setLabel('Procurando integrantes').setStringSelectMenuComponent(
      new StringSelectMenuBuilder().setCustomId('roles').setRequired(false).setMinValues(0).setMaxValues(roles.length)
        .addOptions(roles.map(({ name, id }) => ({ label: name, value: id }))),
    ));
  }
  return modal;
}

export function teamCreatedMessage(team) {
  const details = [
    `**Equipe:** ${team.name}`,
    `**Líder:** ${userMention(team.leaderId)}`,
    `**Integrantes:** 1/${team.capacity}`,
    `**Recrutamento:** ${recruitmentLabels[team.recruitment]}`,
  ];
  if (team.roleIds.length) details.push(`**Procurando:** ${team.roleIds.map(roleMention).join(' ')}`);

  const container = new ContainerBuilder().setAccentColor(0x2e7d32)
    .addTextDisplayComponents((text) => text.setContent('## ✅ Equipe criada com sucesso'))
    .addTextDisplayComponents((text) => text.setContent(details.join('\n')))
    .addSeparatorComponents((separator) => separator.setDivider(true))
    .addTextDisplayComponents((text) => text.setContent(`**Seus canais**\n${team.channels.map(({ id }) => channelMention(id)).join('\n')}`));

  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}
