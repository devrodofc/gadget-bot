import { ChannelType, DiscordAPIError, OverwriteType, PermissionFlagsBits, PermissionsBitField, RESTJSONErrorCodes, Routes } from 'discord.js';
import { immediateTransaction } from '../../database/transaction.js';
import { isSnowflake } from '../../config/env.js';
import { teamCreationForm } from '../../templates/team-creation.js';
import { eligibleRecruitmentRoles, teamCategoryName, teamChannels, validateDraft } from './creation-rules.js';
import { teamCreationStore } from './creation-store.js';

const memberAccess = new PermissionsBitField([
  PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AddReactions,
  PermissionFlagsBits.Connect, PermissionFlagsBits.Speak,
]).bitfield;
const botAccess = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ManageChannels;
const requiredPermissions = memberAccess | botAccess | PermissionFlagsBits.ManageRoles;

export function compareRoles(a, b) {
  if (a.position !== b.position) return a.position - b.position;
  if (a.id === b.id) return 0;
  return BigInt(a.id) < BigInt(b.id) ? 1 : -1;
}

export function assignedRoles(roles, member, guildId) {
  return roles.filter(({ id }) => id === guildId || member.roles.includes(id));
}

export function overwrites(guildId, roleId, botId) {
  return [
    { id: guildId, type: OverwriteType.Role, allow: '0', deny: String(PermissionFlagsBits.ViewChannel) },
    { id: roleId, type: OverwriteType.Role, allow: String(memberAccess), deny: '0' },
    { id: botId, type: OverwriteType.Member, allow: String(botAccess), deny: '0' },
  ];
}

export function hasExactOverwrites(channel, expected) {
  const actual = channel.permission_overwrites;
  return actual?.length === expected.length && expected.every((entry) => actual.some((overwrite) =>
    overwrite.id === entry.id && overwrite.type === entry.type && overwrite.allow === entry.allow && overwrite.deny === entry.deny,
  ));
}

function rejectedByDiscord(error) {
  return error instanceof DiscordAPIError && [400, 401, 403, 404].includes(error.status);
}

export function createTeamCreationService(database, { rest, writer, guildId, botUserId, recruitmentRoleIds = [], gatewayChannels }) {
  const store = teamCreationStore(database);
  const roleRoute = Routes.guildRoles(guildId);
  const channelRoute = Routes.guildChannels(guildId);

  async function preflight(leaderId, botId, draft) {
    const signal = AbortSignal.timeout(8_000);
    const [roles, channels, bot, leader] = await Promise.all([
      rest.get(roleRoute, { signal }),
      rest.get(channelRoute, { signal }),
      rest.get(Routes.guildMember(guildId, botId), { signal }),
      rest.get(Routes.guildMember(guildId, leaderId), { signal }).catch((error) => {
        if (error instanceof DiscordAPIError && error.status === 404 && error.code === RESTJSONErrorCodes.UnknownMember) return null;
        throw error;
      }),
    ]);

    if (leader?.user?.id !== leaderId || leader.user.bot) return { reason: 'invalid_member' };
    const botRoles = assignedRoles(roles, bot, guildId);
    const permissions = new PermissionsBitField(botRoles.map((role) => BigInt(role.permissions)));
    if (bot.user?.id !== botId || !botRoles.some(({ id, position }) => id !== guildId && position > 0) ||
        !permissions.has(requiredPermissions)) return { reason: 'bot_permissions', result: 'failure' };

    if (roles.length >= 250 || channels.length + teamChannels.length + 1 > 500 ||
        channels.filter(({ type }) => type === ChannelType.GuildCategory).length >= 50) {
      return { reason: 'resource_limit', result: 'failure' };
    }

    const available = eligibleRecruitmentRoles(roles, recruitmentRoleIds, guildId);
    if (draft.roleIds.some((id) => !available.some((role) => role.id === id))) return { reason: 'invalid_roles' };
    return { roles, channels, bot };
  }

  async function cleanup(resources, reason) {
    let failed = false;
    async function remove(route, missingCode) {
      try {
        await writer.delete(route, { reason, signal: AbortSignal.timeout(8_000) });
      } catch (error) {
        if (!(error instanceof DiscordAPIError && error.status === 404 && error.code === missingCode)) failed = true;
      }
    }

    for (const { id } of [...resources.channels].reverse()) {
      await remove(Routes.channel(id), RESTJSONErrorCodes.UnknownChannel);
    }
    if (resources.categoryId && !failed && !resources.unknownChild) {
      try {
        const channels = await rest.get(channelRoute, { signal: AbortSignal.timeout(8_000) });
        // O REST omite filhos ofuscados. Valide também a topologia do Gateway para evitar desanexá-los.
        const gateway = gatewayChannels?.();
        const removedChannels = new Set(resources.channels.map(({ id }) => id));
        if (!Array.isArray(gateway) || gateway.some(({ id, parentId }) =>
          parentId === resources.categoryId && !removedChannels.has(id)) ||
          channels.some(({ parent_id }) => parent_id === resources.categoryId)) failed = true;
        else await remove(Routes.channel(resources.categoryId), RESTJSONErrorCodes.UnknownChannel);
      } catch {
        failed = true;
      }
    }
    if (resources.roleId) await remove(Routes.guildRole(guildId, resources.roleId), RESTJSONErrorCodes.UnknownRole);
    return failed;
  }

  async function provision({ id, capacity }, leaderId, botId, draft, snapshot, audit) {
    const reason = `GADGET equipe ${id}`;
    const resources = { channels: [] };
    const knownRoles = new Set(snapshot.roles.map((role) => role.id));
    const knownChannels = new Set(snapshot.channels.map((channel) => channel.id));
    let stage = 'reserved';
    let uncertain = false;

    function mark(next) {
      store.stage(id, next);
      stage = next;
    }

    async function mutate(method, route, body) {
      uncertain = true;
      try {
        return await writer[method](route, { body, reason, signal: AbortSignal.timeout(8_000) });
      } catch (error) {
        uncertain = !rejectedByDiscord(error);
        throw error;
      }
    }

    function confirmId(resource, known) {
      if (!isSnowflake(resource?.id) || known.has(resource.id)) throw new Error('ID de recurso inesperado.');
      known.add(resource.id);
      uncertain = false;
      return resource.id;
    }

    async function createChannel(next, body) {
      mark(next);
      const channel = await mutate('post', channelRoute, body);
      if (channel?.guild_id && channel.guild_id !== guildId) throw new Error('Servidor do canal inesperado.');
      confirmId(channel, knownChannels);
      return channel;
    }

    try {
      mark('role');
      const role = await mutate('post', roleRoute, { name: draft.name, permissions: '0', mentionable: false, hoist: false });
      resources.roleId = confirmId(role, knownRoles);
      store.role(id, resources.roleId);

      const currentRoles = await rest.get(roleRoute, { signal: AbortSignal.timeout(8_000) });
      const createdRole = currentRoles.find((item) => item.id === resources.roleId);
      if (!createdRole || createdRole.managed || createdRole.mentionable || BigInt(createdRole.permissions) !== 0n ||
          !assignedRoles(currentRoles, snapshot.bot, guildId).some((botRole) =>
            botRole.id !== guildId && compareRoles(botRole, createdRole) > 0)) throw new Error('Cargo criado fora dos requisitos.');

      const permission_overwrites = overwrites(guildId, resources.roleId, botId);
      const category = await createChannel('category', {
        name: teamCategoryName(draft.name), type: ChannelType.GuildCategory, permission_overwrites,
      });
      resources.categoryId = category.id;
      store.category(id, category.id);
      if (category.type !== ChannelType.GuildCategory || !hasExactOverwrites(category, permission_overwrites)) {
        throw new Error('A categoria não confirmou as permissões esperadas.');
      }

      for (const { purpose, name, type } of teamChannels) {
        const channel = await createChannel(purpose, { name, type, parent_id: category.id, permission_overwrites });
        resources.channels.push({ id: channel.id, purpose });
        store.channel(id, channel.id, purpose);
        if (channel.parent_id !== category.id || channel.type !== type || !hasExactOverwrites(channel, permission_overwrites)) {
          throw new Error('O canal não confirmou a categoria ou as permissões esperadas.');
        }
      }

      mark('assign_role');
      await mutate('put', Routes.guildMemberRole(guildId, leaderId, resources.roleId));
      uncertain = false;
      mark('finalize');
      const result = { result: 'success', team: { id, leaderId, capacity, ...draft, channels: resources.channels } };
      return immediateTransaction(database, () => {
        store.state(id, 'active');
        audit?.persist(result, id);
        return result;
      });
    } catch {
      resources.unknownChild = uncertain && teamChannels.some(({ purpose }) => purpose === stage);
      let cleanupFailed = await cleanup(resources, reason);
      const failure = () => ({
        result: 'failure', teamId: id, stage, uncertain, cleanupFailed,
        reason: cleanupFailed ? 'recovery_failed' : uncertain ? 'creation_incomplete' : 'execution_failed',
      });
      try {
        immediateTransaction(database, () => {
          if (uncertain || cleanupFailed) store.state(id, 'needs_review');
          else store.release(id);
          audit?.persist(failure(), id);
        });
      } catch {
        // Se o banco não aceitar o resultado, a reserva e a intenção continuam disponíveis.
        cleanupFailed = true;
      }
      return failure();
    }
  }

  return {
    async openForm(interaction) {
      const roles = recruitmentRoleIds.length ? await rest.get(roleRoute, { signal: AbortSignal.timeout(1_800) }) : [];
      await interaction.showModal(teamCreationForm(eligibleRecruitmentRoles(roles, recruitmentRoleIds, guildId)));
    },

    async create(serverId, leaderId, input, audit) {
      if (serverId !== guildId || !isSnowflake(leaderId)) return { result: 'denied', reason: 'invalid_member' };
      const { draft, reason } = validateDraft(input);
      if (reason) return { result: 'denied', reason };
      const conflict = store.conflict(guildId, leaderId, draft.normalizedName);
      if (conflict) return { result: 'denied', reason: conflict };

      const botId = botUserId();
      if (!isSnowflake(botId)) return { result: 'failure', reason: 'bot_permissions' };
      const snapshot = await preflight(leaderId, botId, draft);
      if (snapshot.reason) return { result: snapshot.result ?? 'denied', reason: snapshot.reason };

      const reservation = store.reserve(guildId, leaderId, draft, audit);
      if (reservation.reason) return { result: 'denied', reason: reservation.reason };
      return provision(reservation, leaderId, botId, draft, snapshot, audit);
    },
  };
}
