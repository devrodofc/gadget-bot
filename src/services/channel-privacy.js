import { OverwriteType, PermissionFlagsBits } from 'discord.js';

export function everyonePrivacyIssue(permissions) {
  if (permissions === undefined || permissions === null) return 'permissões globais de @everyone indisponíveis';
  if ((BigInt(permissions) & PermissionFlagsBits.Administrator) !== 0n) return 'permissão Administrator em @everyone';
}

export function channelPrivacyIssue(channel, guildId, allowedMemberIds, allowedRoleIds = []) {
  const entries = channel?.permission_overwrites;
  if (!Array.isArray(entries)) return 'substituições de permissões indisponíveis';

  // A negação de @everyone pode ser sobreposta por outro cargo ou por um membro.
  const view = PermissionFlagsBits.ViewChannel;
  const parse = (value) => typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) : null;
  let everyoneDenied = false;
  const seen = new Set();
  for (const entry of entries) {
    const { id, type } = entry;
    const allow = parse(entry.allow ?? '0');
    const deny = parse(entry.deny ?? '0');
    if (seen.has(`${type}:${id}`) || ![OverwriteType.Role, OverwriteType.Member].includes(type) ||
        allow === null || deny === null) return 'substituição de permissão inválida';
    seen.add(`${type}:${id}`);
    if (id === guildId && type === OverwriteType.Role) everyoneDenied = (deny & view) !== 0n && (allow & view) === 0n;
    if ((allow & view) !== 0n) {
      if (type === OverwriteType.Role && !allowedRoleIds.includes(id)) return 'concessão de visualização por cargo';
      if (type === OverwriteType.Member && !allowedMemberIds.includes(id)) return 'concessão de visualização individual';
    }
  }
  if (!everyoneDenied) return 'negação explícita de visualização de @everyone ausente';
}
