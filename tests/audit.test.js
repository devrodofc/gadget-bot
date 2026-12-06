import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, ComponentType, MessageFlags, PermissionsBitField } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { openDatabase } from '../src/database/connection.js';
import { handleInteraction } from '../src/interactions/handle-interaction.js';
import { createAuditService } from '../src/services/audit.js';
import { auditLogMessage } from '../src/templates/audit-log.js';

const guildId = '123456789012345678';
const logChannelId = '123456789012345679';
const interactionId = '123456789012345680';
const actorUserId = '123456789012345681';
const channelId = '123456789012345685';
const logChannel = { id: logChannelId, guild_id: guildId, type: ChannelType.GuildText, permission_overwrites: [{ id: guildId, type: 0, deny: '1024', allow: '0' }] };
const [help] = commands;
const event = {
  guildId, interactionId, actorUserId, channelId,
  action: 'command.execute', origin: 'slash_command', result: 'success',
  metadata: { command: 'help' },
};

function auditFixture(t, database, overrides = {}) {
  const logs = ['info', 'warn', 'error'].map((level) => t.mock.method(console, level, () => {}));
  const rest = { get: t.mock.fn(async () => logChannel), post: t.mock.fn() };
  const record = createAuditService(database, { commands, rest, guildId, logChannelId, ...overrides });
  const rows = () => database.prepare('SELECT * FROM audit_logs').all();
  return { record, rest, rows, logs };
}

function slashCommand(t, overrides = {}) {
  return {
    id: interactionId,
    guildId,
    channelId,
    user: { id: actorUserId },
    commandName: 'help',
    memberPermissions: new PermissionsBitField(),
    isChatInputCommand: () => true,
    reply: t.mock.fn(),
    ...overrides,
  };
}

test('grava antes de enviar o container e deduplica a auditoria da mesma interação', async (t) => {
  using database = openDatabase(':memory:');
  const { record, rest, rows } = auditFixture(t, database);
  rest.get.mock.mockImplementation(async () => {
    assert.equal(rows().length, 1);
    return logChannel;
  });
  await record({ ...event, targetUserId: '123456789012345682', teamId: 'f26284a4-ef14-4f16-aa6d-f977c038e184' });
  await record(event);

  const [row] = rows();
  assert.equal(rows().length, 1);
  assert.equal(row.channel_id, channelId);
  assert.equal(row.guild_id, guildId);
  assert.equal(row.action, 'command.execute');
  assert.equal(row.origin, 'slash_command');
  assert.equal(row.target_user_id, '123456789012345682');
  assert.equal(row.team_id, 'f26284a4-ef14-4f16-aa6d-f977c038e184');
  assert.equal(rest.get.mock.callCount(), 1);
  assert.equal(rest.get.mock.calls[0].arguments[0], `/channels/${logChannelId}`);
  assert.equal(rest.post.mock.callCount(), 1);
  const [route, { body }] = rest.post.mock.calls[0].arguments;
  assert.equal(route, `/channels/${logChannelId}/messages`);
  assert.equal(body.flags, MessageFlags.IsComponentsV2);
  assert.deepEqual(body.allowed_mentions, { parse: [], users: [], roles: [], replied_user: false });
  assert.equal(body.nonce, row.id);
  assert.equal(body.enforce_nonce, true);
  const [container] = body.components;
  assert.equal(container.type, ComponentType.Container);
  assert.equal(container.accent_color, 0x2e7d32);
  const [title, details, separator, timestamp] = container.components;
  assert.equal(title.content, '## ✅ Comando executado');
  assert.deepEqual(details.content.split('\n').slice(0, 3), [
    `**Responsável:** <@${actorUserId}>`, `**Canal:** <#${channelId}>`, '**Comando:** /help',
  ]);
  const rendered = [title.content, details.content, timestamp.content].join('\n');
  for (const value of [row.id, guildId, logChannelId, row.action, row.origin]) {
    assert.equal(rendered.includes(value), false);
  }
  assert.equal(separator.type, ComponentType.Separator);
  assert.equal(separator.divider, true);
});

test('audita /help, respeita a autorização e ignora interações de outros servidores', async (t) => {
  using database = openDatabase(':memory:');
  const { record, rest, rows } = auditFixture(t, database);
  const allowed = slashCommand(t);
  const denied = slashCommand(t, { id: '123456789012345683' });
  const adminCommand = { ...help, category: 'admin', execute: t.mock.fn() };
  await handleInteraction(allowed, guildId, commands, record);
  await handleInteraction(denied, guildId, [adminCommand], record);
  await handleInteraction(slashCommand(t, { guildId: '123456789012345682' }), guildId, commands, record);
  await handleInteraction(slashCommand(t, { guildId: null }), guildId, commands, record);

  assert.equal(allowed.reply.mock.callCount(), 1);
  assert.equal(denied.reply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
  assert.equal(adminCommand.execute.mock.callCount(), 0);
  assert.equal(rest.post.mock.calls[1].arguments[1].body.components[0].accent_color, 0xf9a825);
  assert.equal(rest.post.mock.calls[1].arguments[1].body.components[0].components[0].content, '## ⚠️ Acesso negado');
  assert.deepEqual(rows().map(({ channel_id }) => channel_id), [channelId, channelId]);
  assert.deepEqual(rows().map(({ result, reason }) => [result, reason]).sort(), [
    ['denied', 'missing_permission'], ['success', null],
  ]);
});

test('renderiza informação administrativa em azul', async (t) => {
  using database = openDatabase(':memory:');
  const { record, rest } = auditFixture(t, database);
  await record({ ...event, result: 'info' });
  const [container] = rest.post.mock.calls[0].arguments[1].body.components;
  assert.equal(container.accent_color, 0x1565c0);
  assert.equal(container.components[0].content, '## 🛡️ Ação administrativa');
});

test('formata a data em Brasília, inclusive na virada de dia e à meia-noite local', () => {
  for (const [utc, expected] of [
    ['2026-12-05T21:06:45.000Z', '05/12/2026 às 18:06:45 (BRT)'],
    ['2026-12-06T02:59:59.000Z', '05/12/2026 às 23:59:59 (BRT)'],
    ['2026-12-06T03:00:00.000Z', '06/12/2026 às 00:00:00 (BRT)'],
  ]) {
    const message = auditLogMessage({ ...event, occurredAt: utc });
    assert.equal(message.components[0].components.at(-1).content, expected);
  }
});

test('grava e publica registros sem usuário ou canal, omitindo as linhas ausentes', async (t) => {
  using database = openDatabase(':memory:');
  const { record, rest, rows } = auditFixture(t, database);
  await record({ ...event, actorUserId: null, channelId: undefined });

  const [row] = rows();
  assert.equal(row.actor_user_id, null);
  assert.equal(row.channel_id, null);
  const [container] = rest.post.mock.calls[0].arguments[1].body.components;
  assert.equal(container.components[1].content, '**Comando:** /help');
});

test('omite credenciais, conteúdo privado e valores não permitidos no banco, no terminal e no Discord', async (t) => {
  using database = openDatabase(':memory:');
  const { record, rest, rows, logs } = auditFixture(t, database);
  const credential = 'MARCADOR_CREDENCIAL';
  const privateText = 'MARCADOR_CONTEUDO_PRIVADO';
  const sqlText = "texto com 'aspas'; e -- pontuação";
  await record({
    ...event,
    token: credential,
    reason: credential,
    metadata: { command: 'help', password: credential, content: privateText, other: sqlText },
  });
  await record({ ...event, interactionId: '123456789012345683', actorUserId: sqlText });
  await record({ ...event, interactionId: '123456789012345683', channelId: sqlText });
  await record({ ...event, interactionId: '123456789012345683', metadata: { command: sqlText } });

  assert.equal(rest.post.mock.callCount(), 1);
  assert.equal(rows().length, 1);
  assert.deepEqual(JSON.parse(rows()[0].metadata), { command: 'help' });
  const outputs = JSON.stringify([
    rows(), rest.post.mock.calls[0].arguments, logs.flatMap(({ mock }) => mock.calls.map((call) => call.arguments)),
  ]);
  for (const value of [credential, privateText, sqlText]) assert.equal(outputs.includes(value), false);
});

test('preserva a resposta e a auditoria se o envio ao canal falhar', async (t) => {
  using database = openDatabase(':memory:');
  const { record, rest, rows, logs } = auditFixture(t, database);
  const interaction = slashCommand(t);
  rest.post.mock.mockImplementation(async () => { throw new Error('MARCADOR_CREDENCIAL'); });
  const execute = t.mock.fn(help.execute);

  await handleInteraction(interaction, guildId, [{ ...help, execute }], record);

  assert.equal(execute.mock.callCount(), 1);
  assert.equal(interaction.reply.mock.callCount(), 1);
  assert.equal(rows()[0].result, 'success');
  const warnings = logs[1].mock.calls.map(({ arguments: args }) => args.join(' '));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /\[WARN\].*preservado no SQLite/);
  assert.doesNotMatch(warnings[0], /MARCADOR_CREDENCIAL/);
});

test('mantém a auditoria local sem canal e recusa canais de outro servidor ou tipo', async (t) => {
  using database = openDatabase(':memory:');
  const { record, rest, rows } = auditFixture(t, database, { logChannelId: undefined });
  await record(event);
  assert.equal(rows().length, 1);
  assert.equal(rest.get.mock.callCount(), 0);

  let channel = { ...logChannel, guild_id: '123456789012345682' };
  const get = t.mock.fn(async () => channel);
  const post = t.mock.fn();
  const recordConfigured = createAuditService(database, { commands, guildId, logChannelId, rest: { get, post } });
  await recordConfigured({ ...event, interactionId: '123456789012345683' });
  channel = { ...logChannel, type: ChannelType.GuildForum };
  await recordConfigured({ ...event, interactionId: '123456789012345684' });
  assert.equal(rows().length, 3);
  assert.equal(post.mock.callCount(), 0);
});

test('audita falhas de execução em vermelho e mantém a resposta de erro privada', async (t) => {
  using database = openDatabase(':memory:');
  const { record, rest, rows, logs } = auditFixture(t, database);
  const interaction = slashCommand(t);
  const failingCommand = { ...help, execute: async () => { throw new Error('erro interno privado'); } };

  await handleInteraction(interaction, guildId, [failingCommand], record);

  const [row] = rows();
  assert.equal(row.result, 'failure');
  assert.equal(row.reason, 'execution_failed');
  assert.equal(interaction.reply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
  const [container] = rest.post.mock.calls[0].arguments[1].body.components;
  assert.equal(container.accent_color, 0xc62828);
  assert.equal(container.components[0].content, '## ❌ Erro na execução');
  assert.deepEqual(logs[2].mock.calls[0].arguments, ['[ERROR] Falha na execução da ação registrada na auditoria.']);
});

test('uma falha no SQLite impede publicar um evento sem registro local', async (t) => {
  const database = openDatabase(':memory:');
  const { record, rest, logs } = auditFixture(t, database);
  database.close();
  await record(event);
  assert.equal(rest.get.mock.callCount(), 0);
  assert.deepEqual(logs[2].mock.calls[0].arguments, ['[ERROR] Falha ao gravar o evento de auditoria no SQLite.']);
});

test('um canal sem bloqueio de @everyone conserva auditoria local de eventos comuns e administrativos', async (t) => {
  using database = openDatabase(':memory:');
  const { record, rest, rows } = auditFixture(t, database);
  rest.get.mock.mockImplementation(async () => ({ ...logChannel, permission_overwrites: [] }));
  await record(event);
  await record({ ...event, interactionId: '123456789012345686', origin: 'button',
    action: 'team.manage.expel', metadata: { name: 'Pixel Forge', motive: 'Teste' } });
  assert.equal(rows().length, 2);
  assert.equal(rest.post.mock.callCount(), 0);
});
