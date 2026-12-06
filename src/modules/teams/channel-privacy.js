import { ChannelType, Routes } from 'discord.js';
import { isSnowflake } from '../../config/env.js';
import { channelPrivacyIssue, everyonePrivacyIssue } from '../../services/channel-privacy.js';
import { hasExactOverwrites } from './creation.js';
import { teamChannels } from './creation-rules.js';

export function createTeamChannelPrivacy(database, { rest, guildId, botUserId, everyonePermissions }) {
  const registered = database.prepare('SELECT channel_id, purpose FROM team_channels WHERE team_id = ?');
  const types = new Map(teamChannels.map(({ purpose, type }) => [purpose, type]));

  return async function checkTeamPrivacy(team) {
    const bot = botUserId();
    if (team.guild_id !== guildId || !isSnowflake(bot) || !isSnowflake(team.category_id)) return 'topologia indisponível';
    const baseIssue = everyonePermissions && everyonePrivacyIssue(await everyonePermissions());
    if (baseIssue) return baseIssue;
    const rows = registered.all(team.id);
    if (rows.length !== types.size) return 'canais registrados incompletos';
    const visible = await rest.get(Routes.guildChannels(guildId), { signal: AbortSignal.timeout(5_000) });
    const channels = new Map(visible.map((entry) => [entry.id, entry]));
    const category = channels.get(team.category_id);
    if (category?.type !== ChannelType.GuildCategory || category.parent_id != null ||
        (category.guild_id && category.guild_id !== guildId)) return 'categoria divergente ou inacessível';

    const members = [bot];
    const roles = [team.role_id];
    const categoryIssue = channelPrivacyIssue(category, guildId, members, roles);
    if (categoryIssue) return categoryIssue;
    for (const { channel_id, purpose } of rows) {
      const channel = channels.get(channel_id);
      if (!channel || channel.type !== types.get(purpose) || channel.parent_id !== team.category_id ||
          (channel.guild_id && channel.guild_id !== guildId)) return 'canal divergente ou inacessível';
      const issue = channelPrivacyIssue(channel, guildId, members, roles);
      if (issue) return issue;
      if (!hasExactOverwrites(channel, category.permission_overwrites)) return 'canal com permissões fora da categoria';
    }
  };
}
