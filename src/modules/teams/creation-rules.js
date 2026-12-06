import { ChannelType, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { isSnowflake } from '../../config/env.js';

export const teamFormId = 'teams:create:submit';
export const nameLimits = { min: 3, max: 50 };
export const descriptionLimit = 500;
export const recruitmentLabels = { open: 'Aberto', closed: 'Fechado' };

export const teamChannels = [
  { purpose: 'general', name: '「💬・ɢᴇʀᴀʟ」', type: ChannelType.GuildText },
  { purpose: 'media', name: '「🖼️・ᴍɪᴅɪᴀꜱ」', type: ChannelType.GuildText },
  { purpose: 'planning', name: '「📋・ᴘʟᴀɴᴇᴊᴀᴍᴇɴᴛᴏ」', type: ChannelType.GuildText },
  { purpose: 'voice', name: '「🔊・ᴄᴀʟʟ」', type: ChannelType.GuildVoice },
];

export function teamCategoryName(teamName) {
  const prefix = '✦ ';
  const suffix = ' ✦';
  const limit = 100 - prefix.length - suffix.length;
  const uppercase = teamName.normalize('NFD').toUpperCase().replace(/(?<=\p{Script=Latin})\p{M}+/gu, '').normalize('NFC');
  let name = '';
  for (const character of uppercase) {
    let visual = character;
    if (/^[A-Z]$/.test(character)) visual = String.fromCodePoint(0x1D5D4 + character.charCodeAt(0) - 65);
    if (/^[0-9]$/.test(character)) visual = String.fromCodePoint(0x1D7EC + character.charCodeAt(0) - 48);
    if (name.length + visual.length > limit) break;
    name += visual;
  }
  return `${prefix}${name.trimEnd()}${suffix}`;
}

export const creationMessages = {
  inactive_panel: 'Abra o formulário pelo painel de equipes ativo.',
  invalid_member: 'A criação está disponível para membros do servidor da GADGET.',
  invalid_form: 'Os dados do formulário estão incompletos. Abra o formulário novamente.',
  invalid_name: 'Use de 3 a 50 caracteres no nome. São aceitos letras, números, espaços, hífens e sublinhados.',
  invalid_description: 'Use até 500 caracteres na descrição e remova caracteres de controle.',
  invalid_recruitment: 'Selecione Aberto ou Fechado para o recrutamento.',
  invalid_roles: 'Um dos cargos selecionados não está disponível. Abra o formulário novamente.',
  already_member: 'Você já participa de uma equipe.',
  participation_pending: 'Existe uma operação de participação pendente para sua conta. Aguarde ou fale com a administração.',
  creation_pending: 'Já existe uma criação pendente para sua conta. Aguarde a conclusão ou fale com a administração.',
  duplicate_name: 'Já existe uma equipe com esse nome ou uma criação pendente. Escolha outro nome.',
  bot_permissions: 'O bot não tem as permissões ou a posição de cargo necessárias. Avise a administração.',
  resource_limit: 'O servidor atingiu um limite de cargos, categorias ou canais. Avise a administração.',
  execution_failed: 'Não foi possível criar a equipe.',
  creation_incomplete: 'A criação ficou pendente de revisão. Avise a administração antes de tentar novamente.',
  recovery_failed: 'A recuperação automática ficou incompleta. Avise a administração antes de tentar novamente.',
};

export function normalizeTeamName(value) {
  if (typeof value !== 'string') return null;
  const name = value.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]*$/u.test(name) ||
      name.length < nameLimits.min || name.length > nameLimits.max) return null;

  return { name, normalizedName: name.toLocaleLowerCase('pt-BR').normalize('NFKC') };
}

const staffPermissions = new PermissionsBitField([
  PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.MentionEveryone, PermissionFlagsBits.KickMembers, PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.ModerateMembers, PermissionFlagsBits.ViewAuditLog, PermissionFlagsBits.ManageNicknames,
  PermissionFlagsBits.ManageGuildExpressions, PermissionFlagsBits.ManageEvents, PermissionFlagsBits.ManageThreads,
  PermissionFlagsBits.MuteMembers, PermissionFlagsBits.DeafenMembers, PermissionFlagsBits.MoveMembers,
  PermissionFlagsBits.ViewGuildInsights,
]).bitfield;

export function isUnprivilegedTeamRole(role, roleId, guildId) {
  return role?.id === roleId && roleId !== guildId && (!role.guild_id || role.guild_id === guildId) &&
    role.managed === false && role.mentionable === false && role.permissions === '0';
}

export function eligibleRecruitmentRoles(roles, configuredIds, guildId) {
  return roles.filter((role) => role.id !== guildId && (!role.guild_id || role.guild_id === guildId) &&
    configuredIds.includes(role.id) && !role.managed &&
    (BigInt(role.permissions) & staffPermissions) === 0n);
}

export function validateDraft(input) {
  const name = normalizeTeamName(input.name);
  if (!name) return { reason: 'invalid_name' };
  const description = input.description;
  if (description != null && (typeof description !== 'string' || description.length > descriptionLimit ||
      /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u.test(description))) return { reason: 'invalid_description' };
  if (typeof input.recruitment !== 'string' || !Object.hasOwn(recruitmentLabels, input.recruitment)) {
    return { reason: 'invalid_recruitment' };
  }
  const { roleIds } = input;
  if (!Array.isArray(roleIds) || roleIds.length > 25 || roleIds.some((id) => !isSnowflake(id)) ||
      new Set(roleIds).size !== roleIds.length) return { reason: 'invalid_roles' };

  return { draft: { ...name, description: description?.trim() || null, recruitment: input.recruitment, roleIds } };
}
