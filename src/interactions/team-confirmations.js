import { randomUUID } from 'node:crypto';
import { isTeamId } from '../modules/teams/participation.js';

export function createTeamConfirmations(now = Date.now) {
  const requests = new Map();
  return {
    remember(interaction, entry) {
      const time = now();
      for (const [nonce, request] of requests) if (request.expires <= time) requests.delete(nonce);
      const nonce = randomUUID();
      requests.set(nonce, { ...entry, actor: interaction.user.id, guild: interaction.guildId,
        channel: interaction.channelId, expires: time + 300_000 });
      return nonce;
    },
    take(interaction, nonce, accepts) {
      const entry = isTeamId(nonce) && requests.get(nonce);
      if (!entry || entry.expires <= now() || entry.actor !== interaction.user.id ||
          entry.guild !== interaction.guildId || entry.channel !== interaction.channelId || !accepts(entry)) return;
      requests.delete(nonce);
      return entry;
    },
  };
}
