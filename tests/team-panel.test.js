import assert from 'node:assert/strict';
import { createTeamQueries } from '../src/modules/teams/queries.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChannelType, ComponentType, DiscordAPIError, MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { openDatabase } from '../src/database/connection.js';
import { handleInteraction } from '../src/interactions/handle-interaction.js';
import { createTeamPanelService } from '../src/modules/teams/panel.js';
import { createAuditService } from '../src/services/audit.js';
import { teamPanelMessage } from '../src/templates/team-panel.js';

const guildId = '123456789012345601';
const channelId = '123456789012345602';
const botId = '123456789012345603';
const messageId = '123456789012345604';
const replacementId = '123456789012345605';
const adminId = '123456789012345606';
const anotherId = '123456789012345607';
const logChannelId = '123456789012345608';

function discordError(status, code) {
  return new DiscordAPIError({ message: 'Erro simulado' }, code, status, 'PATCH', '/simulado', {});
}

function panelFixture(t, database, options = {}) {
  const destination = options.channelId ?? channelId;
  const permissions = new PermissionsBitField(PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages);
  const channel = { id: destination, guildId, type: ChannelType.GuildText, permissionsFor: () => permissions };
  const guild = { id: guildId, channels: { fetch: async () => channel }, members: { fetchMe: async () => ({ id: botId }) } };
  const rest = { patch: t.mock.fn() };
  const client = { user: { id: botId }, guilds: { fetch: t.mock.fn(async () => guild) }, rest };
  const post = t.mock.fn(async () => ({ id: messageId, channel_id: destination, author: { id: botId } }));
  const config = { client, publisher: { post }, guildId, channelId: destination };
  const service = createTeamPanelService(database, config);
  return { service, config, channel, client, rest, post };
}

function buttonInteraction(t, changes = {}) {
  return {
    id: '123456789012345609', guildId, channelId, message: { id: messageId }, user: { id: anotherId },
    isButton: () => true, customId: 'teams:create', reply: t.mock.fn(), deferReply: t.mock.fn(), editReply: t.mock.fn(), ...changes,
  };
}

function adminInteraction(t, changes = {}) {
  return {
    id: '123456789012345610', guildId, channelId: anotherId, user: { id: adminId },
    memberPermissions: new PermissionsBitField(), isChatInputCommand: () => true, commandName: 'admin',
    options: { getSubcommandGroup: () => 'painel', getSubcommand: () => 'publicar' },
    reply: t.mock.fn(), editReply: t.mock.fn(),
    deferReply: t.mock.fn(async function () { this.deferred = true; }), ...changes,
  };
}

test('constrói o painel público com texto, separadores e os três botões permanentes', () => {
  const message = teamPanelMessage();
  assert.equal(message.flags, MessageFlags.IsComponentsV2);
  assert.deepEqual(message.allowed_mentions, { parse: [] });
  const [container] = message.components;
  assert.equal(container.type, ComponentType.Container);
  const [heading, separator, details, nextSeparator, row, footer] = container.components;
  assert.match(heading.content, /🎮 Central de Equipes — GADGET/);
  assert.equal(separator.type, ComponentType.Separator);
  assert.equal(nextSeparator.type, ComponentType.Separator);
  assert.equal(row.type, ComponentType.ActionRow);
  assert.deepEqual(row.components.map(({ label, custom_id }) => [label, custom_id]), [
    ['Criar equipe', 'teams:create'], ['Minha equipe', 'teams:mine'], ['Buscar equipes', 'teams:browse'],
  ]);
  assert.ok(row.components.every(({ type }) => type === ComponentType.Button));
  assert.match(details.content, /convide integrantes/);
  assert.match(footer.content, /Conectando ideias e desenvolvedores/);
});

test('publica, persiste e edita a mesma mensagem após reabrir o banco', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gadget-panel-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const path = join(directory, 'panel.sqlite');
  let original;
  {
    using db = openDatabase(path);
    const { service, post } = panelFixture(t, db);
    assert.deepEqual(await service.publish(guildId), { messageId, outcome: 'published' });
    const [route, { body }] = post.mock.calls[0].arguments;
    assert.equal(route, `/channels/${channelId}/messages`);
    assert.equal(body.enforce_nonce, true);
    assert.ok(body.nonce);
    original = db.prepare('SELECT * FROM team_panels').get();
    assert.equal(original.created_at, original.updated_at);
    assert.match(original.created_at, /Z$/);
    db.prepare('UPDATE team_panels SET updated_at = ?').run('2026-01-01T00:00:00.000Z');
  }
  using db = openDatabase(path);
  const { service, rest, post } = panelFixture(t, db);
  assert.equal(service.isActive(buttonInteraction(t)), true);
  const clickAfterRestart = buttonInteraction(t, { customId: 'teams:mine' });
  await handleInteraction(clickAfterRestart, guildId, commands, undefined, { teamPanel: service, teamQueries: createTeamQueries(db, { guildId }) });
  assert.match(JSON.stringify(clickAfterRestart.editReply.mock.calls[0].arguments[0]), /ainda não faz parte/);
  assert.deepEqual(await service.publish(guildId), { messageId, outcome: 'updated' });
  assert.equal(post.mock.callCount(), 0);
  assert.equal(rest.patch.mock.calls[0].arguments[0], `/channels/${channelId}/messages/${messageId}`);
  const [current] = db.prepare('SELECT * FROM team_panels').all();
  assert.equal(current.created_at, original.created_at);
  assert.notEqual(current.updated_at, '2026-01-01T00:00:00.000Z');
});

test('valida servidor, canal de texto e permissão de envio sem criar mensagens', async (t) => {
  using db = openDatabase(':memory:');
  const { service, client, channel, post, rest } = panelFixture(t, db);
  await assert.rejects(service.publish(anotherId), /servidor configurado/);
  assert.equal(client.guilds.fetch.mock.callCount(), 0);
  channel.guildId = anotherId;
  await assert.rejects(service.publish(guildId), /canal de texto do servidor/);
  channel.guildId = guildId;
  channel.type = ChannelType.GuildForum;
  await assert.rejects(service.publish(guildId), /canal de texto do servidor/);
  channel.type = ChannelType.GuildText;
  channel.permissionsFor = () => new PermissionsBitField(PermissionFlagsBits.ViewChannel);
  await assert.rejects(service.publish(guildId), /enviar mensagens/);
  assert.equal(post.mock.callCount(), 0);
  assert.equal(rest.patch.mock.callCount(), 0);
});

test('só repõe uma mensagem se o Discord confirmar que ela foi excluída', async (t) => {
  using db = openDatabase(':memory:');
  const { service, rest, post } = panelFixture(t, db);
  await service.publish(guildId);
  for (const error of [discordError(403, 50013), discordError(404, 10003), new Error('Falha de comunicação')]) {
    rest.patch.mock.mockImplementation(async () => { throw error; });
    await assert.rejects(service.publish(guildId), error);
    assert.equal(post.mock.callCount(), 1);
    assert.equal(service.isActive(buttonInteraction(t)), true);
  }

  assert.equal(db.prepare('SELECT message_id FROM team_panel_publications').get().message_id, messageId);
  await assert.rejects(service.publish(guildId), /aguardando confirmação/);
  // A revisão manual confirmou a mensagem antes de liberar a reserva.
  db.prepare('DELETE FROM team_panel_publications WHERE guild_id = ? AND message_id = ?').run(guildId, messageId);
  rest.patch.mock.mockImplementation(async () => { throw discordError(404, 10008); });
  post.mock.mockImplementation(async () => ({ id: replacementId, channel_id: channelId, author: { id: botId } }));
  assert.deepEqual(await service.publish(guildId), { messageId: replacementId, outcome: 'published' });
  assert.equal(post.mock.callCount(), 2);
  assert.equal(service.isActive(buttonInteraction(t)), false);
  assert.equal(service.isActive(buttonInteraction(t, { message: { id: replacementId } })), true);
  assert.equal(db.prepare('SELECT count(*) AS count FROM team_panels').get().count, 1);
});

test('reserva a criação entre conexões SQLite concorrentes', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gadget-panel-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const path = join(directory, 'panel.sqlite');
  using first = openDatabase(path);
  using second = openDatabase(path);
  const one = panelFixture(t, first);
  const two = panelFixture(t, second);
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  one.post.mock.mockImplementation(() => {
    started.resolve();
    return response.promise;
  });

  const publication = one.service.publish(guildId);
  await started.promise;
  try {
    await assert.rejects(one.service.publish(guildId), /em andamento/);
    await assert.rejects(two.service.publish(guildId), /em andamento/);
    assert.equal(two.post.mock.callCount(), 0);
  } finally {
    response.resolve({ id: messageId, channel_id: channelId, author: { id: botId } });
    await publication;
  }
  assert.equal(two.service.isActive(buttonInteraction(t)), true);
});

test('libera a reserva em recusa definitiva e mantém a reserva em falha de comunicação', async (t) => {
  using db = openDatabase(':memory:');
  const { service, post, config } = panelFixture(t, db);
  post.mock.mockImplementation(async () => { throw discordError(403, 50013); });
  await assert.rejects(service.publish(guildId), /recusou a publicação/);
  assert.equal(db.prepare('SELECT count(*) AS count FROM team_panel_publications').get().count, 0);
  post.mock.mockImplementation(async () => { throw new Error('Falha de comunicação'); });
  await assert.rejects(service.publish(guildId), /não confirmou/);
  const restarted = createTeamPanelService(db, config);
  await assert.rejects(restarted.publish(guildId), /aguardando confirmação/);
  assert.equal(post.mock.callCount(), 2);
  assert.equal(db.prepare('SELECT count(*) AS count FROM team_panel_publications').get().count, 1);
});

test('mudar o canal cria um novo painel e deixa a mensagem anterior no Discord', async (t) => {
  using db = openDatabase(':memory:');
  const first = panelFixture(t, db);
  await first.service.publish(guildId);
  const second = panelFixture(t, db, { channelId: anotherId });
  await second.service.publish(guildId);

  assert.equal(second.rest.patch.mock.callCount(), 0);
  assert.equal(second.post.mock.calls[0].arguments[0], `/channels/${anotherId}/messages`);
  assert.equal(first.service.isActive(buttonInteraction(t)), false);
  assert.equal(second.service.isActive(buttonInteraction(t, { channelId: anotherId })), true);
});

test('os três botões roteiam as ações e auditam apenas o acionamento', async (t) => {
  using db = openDatabase(':memory:');
  const { service } = panelFixture(t, db);
  await service.publish(guildId);
  t.mock.method(console, 'info', () => {});
  const post = t.mock.fn();
  const rest = { get: async () => ({ id: logChannelId, guild_id: guildId, type: ChannelType.GuildText, permission_overwrites: [{ id: guildId, type: 0, deny: '1024', allow: '0' }] }), post };
  const record = createAuditService(db, { commands, rest, guildId, logChannelId });
  const teamCreation = { openForm: t.mock.fn() };
  const teamQueries = createTeamQueries(db, { guildId });
  for (const [index, [customId, text]] of [
    ['teams:create', null], ['teams:mine', /ainda não faz parte/], ['teams:browse', /Nenhuma equipe ativa/],
  ].entries()) {
    const interaction = buttonInteraction(t, { id: `12345678901234562${index}`, customId });
    await handleInteraction(interaction, guildId, commands, record, { teamPanel: service, teamCreation, teamQueries });
    if (text) {
      assert.equal(interaction.deferReply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
      assert.match(JSON.stringify(interaction.editReply.mock.calls[0].arguments[0]), text);
    } else {
      assert.deepEqual(teamCreation.openForm.mock.calls[0].arguments, [interaction]);
      assert.equal(interaction.reply.mock.callCount(), 0);
    }
  }
  const rows = db.prepare('SELECT action, origin, result, metadata FROM audit_logs ORDER BY rowid').all();
  assert.deepEqual(rows.map(({ action, origin, result }) => [action, origin, result]), Array(3).fill(['team_panel.button', 'button', 'success']));
  assert.deepEqual(rows.map(({ metadata }) => JSON.parse(metadata).buttonId), ['teams:create', 'teams:mine', 'teams:browse']);
  const { components } = post.mock.calls[0].arguments[1].body;
  assert.equal(components[0].components[0].content, '## 🔘 Botão acionado');
});

test('trata botão desconhecido e recusa mensagem, canal e servidor que não correspondem ao painel', async (t) => {
  using db = openDatabase(':memory:');
  const { service } = panelFixture(t, db);
  await service.publish(guildId);
  const record = t.mock.fn();
  for (const overrides of [{ message: { id: anotherId } }, { channelId: anotherId }]) {
    const interaction = buttonInteraction(t, overrides);
    await handleInteraction(interaction, guildId, commands, record, { teamPanel: service });
    assert.match(interaction.reply.mock.calls[0].arguments[0].content, /não está ativo/);
    assert.equal(interaction.reply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
  }
  const unknown = buttonInteraction(t, { customId: 'teams:unknown' });
  await handleInteraction(unknown, guildId, commands, record, { teamPanel: service });
  assert.match(unknown.reply.mock.calls[0].arguments[0].content, /não está disponível/);
  const foreign = buttonInteraction(t, { guildId: anotherId });
  await handleInteraction(foreign, guildId, commands, record, { teamPanel: service });
  assert.equal(foreign.reply.mock.callCount(), 0);
  assert.deepEqual(record.mock.calls.map(({ arguments: [event] }) => event.result), ['denied', 'denied']);
});

test('comando administrativo exige lista explícita, defere em privado e audita a operação', async (t) => {
  using db = openDatabase(':memory:');
  const { service, post } = panelFixture(t, db);
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'info', () => {});
  const record = createAuditService(db, { guildId, commands });
  const unauthorized = adminInteraction(t, {
    id: '123456789012345611', memberPermissions: new PermissionsBitField(PermissionFlagsBits.Administrator),
  });
  await handleInteraction(unauthorized, guildId, commands, record, { teamPanel: service, adminUserIds: [] });
  assert.equal(unauthorized.reply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
  assert.equal(post.mock.callCount(), 0);

  const allowed = adminInteraction(t);
  const publish = t.mock.method(service, 'publish');
  await handleInteraction(allowed, guildId, commands, record, { teamPanel: service, adminUserIds: [adminId] });
  assert.equal(allowed.deferReply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
  assert.match(allowed.editReply.mock.calls[0].arguments[0], /publicado/);
  assert.equal(post.mock.callCount(), 1);
  assert.equal(publish.mock.callCount(), 1);
  const rows = db.prepare('SELECT result, metadata FROM audit_logs ORDER BY rowid').all();
  assert.deepEqual(rows.map(({ result }) => result), ['denied', 'info']);
  assert.deepEqual(JSON.parse(rows[1].metadata), { command: 'admin painel publicar', outcome: 'published' });
});

test('preserva a auditoria de publicação se a confirmação privada falhar', async (t) => {
  using db = openDatabase(':memory:');
  const { service, post } = panelFixture(t, db);
  t.mock.method(console, 'error', () => {});
  const record = t.mock.fn();
  const interaction = adminInteraction(t, { editReply: async () => { throw new Error('ERRO_PRIVADO'); } });

  await handleInteraction(interaction, guildId, commands, record, { teamPanel: service, adminUserIds: [adminId] });

  assert.equal(post.mock.callCount(), 1);
  assert.equal(service.isActive(buttonInteraction(t)), true);
  const [event] = record.mock.calls[0].arguments;
  assert.equal(event.result, 'info');
  assert.equal(event.metadata.outcome, 'published');
});
