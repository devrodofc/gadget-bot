import { ChannelType, DiscordAPIError, OverwriteType, PermissionFlagsBits, PermissionsBitField, RESTJSONErrorCodes, Routes } from 'discord.js';
import { isSnowflake } from '../../config/env.js';
import { assignedRoles, compareRoles, hasExactOverwrites, overwrites } from './creation.js';
import { teamChannels } from './creation-rules.js';

export class DeletionSafetyError extends Error {}

const required = [PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageRoles];
const channelTypes = new Map(teamChannels.map(({ purpose, type }) => [purpose, type]));
const unknownChannel = RESTJSONErrorCodes.UnknownChannel;
const unknownRole = RESTJSONErrorCodes.UnknownRole;

function isMissing(error, code) {
  return error instanceof DiscordAPIError && error.status === 404 && error.code === code;
}

function requestOptions() {
  return { signal: AbortSignal.timeout(8_000) };
}

export function createDeletionDiscord({ writer, guildId, botUserId, gatewayChannels, protectedChannelIds = [], recruitmentRoleIds = [] }) {
  async function getChannel(id) {
    try {
      const channel = await writer.get(Routes.channel(id), requestOptions());
      if (!channel || typeof channel !== 'object') throw new DeletionSafetyError('deletion_inventory');
      return channel;
    } catch (error) {
      if (isMissing(error, unknownChannel)) return null;
      throw error;
    }
  }

  async function remove(route, missing, teamId) {
    try {
      await writer.delete(route, { ...requestOptions(), reason: `GADGET • Exclusão da equipe ${teamId}` });
    } catch (error) {
      if (!isMissing(error, missing)) throw error;
    }
  }

  function checkInventory(inventory, categoryId, knownIds) {
    if (!Array.isArray(inventory)) throw new DeletionSafetyError('deletion_inventory');
    if (inventory.some(({ id, parentId }) => parentId === categoryId && !knownIds.has(id))) {
      throw new DeletionSafetyError('deletion_resources');
    }
  }

  return async function removeResources({ team, resources }, mark, guard) {
    const botId = botUserId();
    if (!isSnowflake(botId) || botId === team.role_id || recruitmentRoleIds.includes(team.role_id)) {
      throw new DeletionSafetyError('deletion_resources');
    }
    const channelRows = resources.filter(({ kind }) => channelTypes.has(kind));
    const categoryRow = resources.find(({ kind }) => kind === 'category');
    const roleRow = resources.find(({ kind }) => kind === 'role');
    const knownIds = new Set(channelRows.map(({ resource_id }) => resource_id));
    const allChannelIds = new Set([...knownIds, team.category_id]);

    function checkRole(roles, member) {
      if (member?.user?.id !== botId || !Array.isArray(member.roles)) throw new DeletionSafetyError('deletion_permissions');
      const botRoles = assignedRoles(roles, member, guildId);
      const permissions = new PermissionsBitField(botRoles.map(({ permissions }) => BigInt(permissions)));
      if (!permissions.has(required)) throw new DeletionSafetyError('deletion_permissions');
      const role = roles.find(({ id }) => id === team.role_id);
      if (!role) return false;
      if (roleRow.removed_at || role.managed !== false || role.permissions !== '0' || role.mentionable !== false ||
          botRoles.some(({ id }) => id === role.id)) throw new DeletionSafetyError('deletion_resources');
      if (!botRoles.some((candidate) => candidate.id !== guildId && compareRoles(candidate, role) > 0)) {
        throw new DeletionSafetyError('deletion_permissions');
      }
      return true;
    }

    const roleList = () => writer.get(Routes.guildRoles(guildId), requestOptions());
    const botMember = () => writer.get(Routes.guildMember(guildId, botId), requestOptions());

    async function inspectGuild() {
      const [guild, roles, member, listed] = await Promise.all([
        writer.get(Routes.guild(guildId), requestOptions()),
        roleList(),
        botMember(),
        writer.get(Routes.guildChannels(guildId), requestOptions()),
      ]);
      if (guild?.id !== guildId) throw new DeletionSafetyError('deletion_resources');
      // O REST omite canais invisíveis. O Gateway entrega seus IDs e parent_id mesmo ofuscados.
      checkInventory(gatewayChannels(), team.category_id, knownIds);
      checkInventory(listed.map(({ id, parent_id }) => ({ id, parentId: parent_id })), team.category_id, knownIds);
      const protectedIds = [...protectedChannelIds, guild.afk_channel_id, guild.system_channel_id, guild.rules_channel_id,
        guild.public_updates_channel_id, guild.safety_alerts_channel_id, guild.widget_channel_id];
      if (protectedIds.some((id) => allChannelIds.has(id)) || listed.some((channel) =>
        !allChannelIds.has(channel.id) && channel.permission_overwrites?.some(({ id, type }) => id === team.role_id && type === OverwriteType.Role))) {
        throw new DeletionSafetyError('deletion_resources');
      }
      return checkRole(roles, member);
    }

    const expected = overwrites(guildId, team.role_id, botId);
    function checkChannel(channel, row, roleExists) {
      if (!channel) return;
      const category = row.kind === 'category';
      if (row.removed_at || channel.guild_id !== guildId || channel.id !== row.resource_id ||
          channel.type !== (category ? ChannelType.GuildCategory : channelTypes.get(row.kind)) ||
          (category ? channel.parent_id != null : channel.parent_id !== team.category_id) ||
          !(hasExactOverwrites(channel, expected) ||
            (!roleExists && hasExactOverwrites(channel, expected.filter(({ id }) => id !== team.role_id))))) {
        throw new DeletionSafetyError('deletion_resources');
      }
    }

    const roleExists = await inspectGuild();
    const rows = [...channelRows, categoryRow];
    const current = await Promise.all(rows.map(({ resource_id }) => getChannel(resource_id)));
    rows.forEach((row, index) => checkChannel(current[index], row, roleExists));
    if (!current.at(-1) && current.slice(0, -1).some(Boolean)) throw new DeletionSafetyError('deletion_resources');

    for (const row of channelRows) {
      if (row.removed_at) continue;
      const channel = await getChannel(row.resource_id);
      checkChannel(channel, row, roleExists);
      checkInventory(gatewayChannels(), team.category_id, knownIds);
      if (guard) await guard();
      if (channel) await remove(Routes.channel(row.resource_id), unknownChannel, team.id);
      mark(row.kind);
    }

    const remainingRole = await inspectGuild();
    if (!categoryRow.removed_at) {
      const category = await getChannel(team.category_id);
      checkChannel(category, categoryRow, remainingRole);
      checkInventory(gatewayChannels(), team.category_id, knownIds);
      if (guard) await guard();
      if (category) await remove(Routes.channel(team.category_id), unknownChannel, team.id);
      mark('category');
    }
    if (!roleRow.removed_at) {
      const [roles, member] = await Promise.all([roleList(), botMember()]);
      if (guard) await guard();
      if (checkRole(roles, member)) await remove(Routes.guildRole(guildId, team.role_id), unknownRole, team.id);
      mark('role');
    }
  };
}
