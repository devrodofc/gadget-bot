import { ButtonStyle } from 'discord.js';

export const panelActions = new Map([
  ['teams:create', {
    emoji: '➕', label: 'Criar equipe', style: ButtonStyle.Primary,
    description: 'Crie sua própria equipe e convide integrantes.',
  }],
  ['teams:mine', {
    emoji: '👥', label: 'Minha equipe', style: ButtonStyle.Secondary,
    description: 'Visualize e gerencie sua equipe.',
  }],
  ['teams:browse', {
    emoji: '🔎', label: 'Buscar equipes', style: ButtonStyle.Secondary,
    description: 'Explore as equipes e encontre oportunidades de colaboração.',
  }],
]);
