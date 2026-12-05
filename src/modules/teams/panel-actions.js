import { ButtonStyle } from 'discord.js';

export const panelActions = new Map([
  ['teams:create', {
    emoji: '➕', label: 'Criar equipe', style: ButtonStyle.Primary,
    description: 'Crie sua própria equipe e convide integrantes.',
    response: 'A criação de equipes está em desenvolvimento.',
  }],
  ['teams:mine', {
    emoji: '👥', label: 'Minha equipe', style: ButtonStyle.Secondary,
    description: 'Visualize e gerencie sua equipe.',
    response: 'A visualização e o gerenciamento da sua equipe estão em desenvolvimento.',
  }],
  ['teams:browse', {
    emoji: '🔎', label: 'Buscar equipes', style: ButtonStyle.Secondary,
    description: 'Explore as equipes e encontre oportunidades de colaboração.',
    response: 'A busca de equipes está em desenvolvimento.',
  }],
]);
