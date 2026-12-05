import { ActionRowBuilder, ButtonBuilder, ContainerBuilder, MessageFlags } from 'discord.js';
import { panelActions } from '../modules/teams/panel-actions.js';

const panel = {
  accentColor: 0x1565c0,
  title: '🎮 Central de Equipes — GADGET',
  introduction: 'Encontre pessoas que compartilham seus interesses, forme sua equipe e desenvolva projetos juntos.',
  footer: 'GADGET • Conectando ideias e desenvolvedores.',
};

export function teamPanelMessage() {
  const details = [...panelActions.values()]
    .map(({ emoji, label, description }) => `**${emoji} ${label}**\n${description}`)
    .join('\n\n');
  const buttons = new ActionRowBuilder().addComponents(
    [...panelActions].map(([id, { emoji, label, style }]) =>
      new ButtonBuilder().setCustomId(id).setEmoji(emoji).setLabel(label).setStyle(style),
    ),
  );
  const container = new ContainerBuilder()
    .setAccentColor(panel.accentColor)
    .addTextDisplayComponents((text) => text.setContent(`# ${panel.title}\n\n${panel.introduction}`))
    .addSeparatorComponents((separator) => separator.setDivider(true))
    .addTextDisplayComponents((text) => text.setContent(details))
    .addSeparatorComponents((separator) => separator.setDivider(true))
    .addActionRowComponents(buttons)
    .addTextDisplayComponents((text) => text.setContent(`-# ${panel.footer}`));

  return {
    flags: MessageFlags.IsComponentsV2,
    allowed_mentions: { parse: [] },
    components: [container.toJSON()],
  };
}
