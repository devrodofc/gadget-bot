const snowflakePattern = /^[1-9]\d{16,19}$/;
const maxSnowflake = (1n << 64n) - 1n;

export function isSnowflake(value) {
  return typeof value === 'string' && snowflakePattern.test(value) && BigInt(value) <= maxSnowflake;
}

export function readConfig(env = process.env) {
  const token = env.DISCORD_TOKEN?.trim();
  const clientId = env.DISCORD_CLIENT_ID?.trim();
  const guildId = env.DISCORD_GUILD_ID?.trim();
  const logChannelId = env.DISCORD_LOG_CHANNEL_ID?.trim();
  const teamPanelChannelId = env.DISCORD_TEAM_PANEL_CHANNEL_ID?.trim();
  const adminUserIds = env.DISCORD_ADMIN_USER_IDS?.trim().split(',').map((id) => id.trim()).filter(Boolean) ?? [];
  const recruitmentRoleIds = [...new Set(env.DISCORD_TEAM_RECRUITMENT_ROLE_IDS?.split(',')
    .map((id) => id.trim()).filter(Boolean))];
  const invalid = [];

  if (!token || /\s/.test(token)) invalid.push('DISCORD_TOKEN');

  for (const [name, value] of [
    ['DISCORD_CLIENT_ID', clientId],
    ['DISCORD_GUILD_ID', guildId],
  ]) {
    if (!isSnowflake(value)) invalid.push(name);
  }

  if (logChannelId && !isSnowflake(logChannelId)) invalid.push('DISCORD_LOG_CHANNEL_ID');
  if (adminUserIds.some((id) => !isSnowflake(id))) invalid.push('DISCORD_ADMIN_USER_IDS');
  if (teamPanelChannelId && !isSnowflake(teamPanelChannelId)) invalid.push('DISCORD_TEAM_PANEL_CHANNEL_ID');
  if (recruitmentRoleIds.length > 25 || recruitmentRoleIds.some((id) => !isSnowflake(id))) {
    invalid.push('DISCORD_TEAM_RECRUITMENT_ROLE_IDS');
  }

  if (invalid.length > 0) {
    throw new Error(`Variáveis de ambiente ausentes ou inválidas (${invalid.join(', ')}).`);
  }

  return {
    token, clientId, guildId,
    adminUserIds: [...new Set(adminUserIds)],
    ...(logChannelId ? { logChannelId } : {}),
    ...(teamPanelChannelId ? { teamPanelChannelId } : {}),
    ...(recruitmentRoleIds.length ? { recruitmentRoleIds } : {}),
  };
}
