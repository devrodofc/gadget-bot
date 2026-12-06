import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MessageFlags } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { handleInteraction } from '../src/interactions/handle-interaction.js';
import { handleInviteButton } from '../src/interactions/team-invites.js';
import { createManagementHandler } from '../src/interactions/team-management.js';
import { createParticipationHandler } from '../src/interactions/team-participation.js';
import { invitePrefix } from '../src/modules/teams/invites.js';
import { managementPrefix } from '../src/modules/teams/management.js';
import { participationPrefix } from '../src/modules/teams/participation.js';

const guildId = '123456789012345678';
const actor = '123456789012345679';
const channelId = '123456789012345680';

test('interações inválidas recebem resposta privada antes da publicação externa da auditoria', async () => {
  for (const [customId, handle] of [
    [`${invitePrefix}bad`, (interaction, recordAudit) => handleInviteButton(interaction, {}, recordAudit, invitePrefix)],
    [`${managementPrefix}bad`, (interaction, recordAudit) => createManagementHandler({ recordAudit }).respond(interaction)],
    [`${participationPrefix}bad`, (interaction, recordAudit) => createParticipationHandler({ recordAudit })(interaction)],
  ]) {
    const observed = [];
    const recordAudit = async () => observed.push('audit');
    await handle({ user: { id: actor }, guildId, channelId, customId, reply: async (payload) => {
      assert.ok(payload.flags & MessageFlags.Ephemeral);
      observed.push('reply');
    } }, recordAudit);
    assert.deepEqual(observed, ['reply', 'audit']);
  }
});

test('roteamento descarta DMs antes de ler dados de uma superfície privilegiada', async (t) => {
  const recordAudit = t.mock.fn();
  for (const method of ['isAutocomplete', 'isModalSubmit', 'isButton', 'isChatInputCommand']) {
    const touch = t.mock.fn();
    const interaction = { guildId: null, [method]: touch };
    await handleInteraction(interaction, guildId, commands, recordAudit);
    assert.equal(touch.mock.callCount(), 0);
  }
  assert.equal(recordAudit.mock.callCount(), 0);
});
