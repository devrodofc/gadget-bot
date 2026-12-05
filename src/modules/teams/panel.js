import { randomBytes } from 'node:crypto';
import { ChannelType, DiscordAPIError, PermissionFlagsBits, RESTJSONErrorCodes, Routes } from 'discord.js';
import { isSnowflake } from '../../config/env.js';
import { teamPanelMessage } from '../../templates/team-panel.js';

export class TeamPanelError extends Error {}

export function createTeamPanelService(database, { client, publisher, guildId, channelId }) {
  const find = database.prepare('SELECT channel_id, message_id FROM team_panels WHERE guild_id = ?');
  const update = database.prepare(`
    UPDATE team_panels SET updated_at = ? WHERE guild_id = ? AND channel_id = ? AND message_id = ?
  `);
  const reserve = database.prepare(`
    INSERT INTO team_panel_publications (guild_id, channel_id, nonce, started_at)
    SELECT ?, ?, ?, ? WHERE (SELECT message_id FROM team_panels WHERE guild_id = ?) IS ?
    ON CONFLICT (guild_id) DO NOTHING
  `);
  const release = database.prepare('DELETE FROM team_panel_publications WHERE guild_id = ? AND nonce = ?');
  const save = database.prepare(`
    INSERT INTO team_panels (guild_id, channel_id, message_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (guild_id) DO UPDATE SET channel_id = excluded.channel_id, message_id = excluded.message_id,
      created_at = excluded.created_at, updated_at = excluded.updated_at
  `);
  let publishing = false;

  async function validateChannel() {
    if (!isSnowflake(channelId)) throw new TeamPanelError('Configure o canal do painel antes de publicar.');

    const guild = await client.guilds.fetch({ guild: guildId, force: true, withCounts: false });
    const channel = await guild.channels.fetch(channelId, { force: true });
    if (guild.id !== guildId || channel?.id !== channelId || channel.guildId !== guildId || channel.type !== ChannelType.GuildText) {
      throw new TeamPanelError('O painel requer um canal de texto do servidor configurado.');
    }

    const bot = await guild.members.fetchMe({ force: true });
    if (!channel.permissionsFor(bot)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
      throw new TeamPanelError('O bot precisa conseguir visualizar o canal do painel e enviar mensagens nele.');
    }
  }

  async function create(previous, body) {
    const nonce = randomBytes(16).toString('base64url');
    const reserved = reserve.run(guildId, channelId, nonce, new Date().toISOString(), guildId, previous?.message_id ?? null);
    if (reserved.changes !== 1) {
      throw new TeamPanelError('Já existe uma publicação em andamento ou aguardando confirmação. Verifique o painel antes de tentar novamente.');
    }

    let message;
    try {
      message = await publisher.post(Routes.channelMessages(channelId), {
        body: { ...body, nonce, enforce_nonce: true },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      // O cliente de publicação não repete pedidos após falhas ambíguas.
      if (error instanceof DiscordAPIError && [400, 401, 403, 404].includes(error.status)) {
        release.run(guildId, nonce);
        throw new TeamPanelError('O Discord recusou a publicação. Verifique o canal do painel e o acesso do bot.');
      }
      throw new TeamPanelError('O Discord não confirmou a publicação. Verifique o canal antes de tentar criar outro painel.');
    }

    if (!isSnowflake(message?.id) || message.channel_id !== channelId || message.author?.id !== client.user?.id) {
      throw new TeamPanelError('A publicação não pôde ser confirmada. Verifique o canal do painel.');
    }

    const now = new Date().toISOString();
    database.exec('BEGIN IMMEDIATE');
    try {
      save.run(guildId, channelId, message.id, now, now);
      release.run(guildId, nonce);
      database.exec('COMMIT');
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      throw error;
    }
    return { messageId: message.id, outcome: 'published' };
  }

  return {
    isActive(interaction) {
      if (interaction.guildId !== guildId || !channelId || interaction.channelId !== channelId) return false;
      const active = find.get(guildId);
      return active?.channel_id === channelId && active.message_id === interaction.message?.id;
    },

    async publish(serverId) {
      if (serverId !== guildId) throw new TeamPanelError('O painel pertence ao servidor configurado.');
      if (publishing) throw new TeamPanelError('Já existe uma publicação do painel em andamento.');
      publishing = true;

      try {
        await validateChannel();
        const body = teamPanelMessage();
        const previous = find.get(guildId);
        if (previous?.channel_id === channelId) {
          try {
            await client.rest.patch(Routes.channelMessage(channelId, previous.message_id), {
              body, signal: AbortSignal.timeout(10_000),
            });
          } catch (error) {
            if (!(error instanceof DiscordAPIError) || error.status !== 404 || error.code !== RESTJSONErrorCodes.UnknownMessage) {
              throw error;
            }
            return await create(previous, body);
          }

          if (update.run(new Date().toISOString(), guildId, channelId, previous.message_id).changes !== 1) {
            throw new TeamPanelError('O painel ativo mudou durante a edição. Execute o comando novamente.');
          }
          return { messageId: previous.message_id, outcome: 'updated' };
        }

        return await create(previous, body);
      } finally {
        publishing = false;
      }
    },
  };
}
