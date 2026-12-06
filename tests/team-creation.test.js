import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChannelType, DiscordAPIError, MessageFlags, PermissionFlagsBits, Routes } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { readConfig } from '../src/config/env.js';
import { openDatabase } from '../src/database/connection.js';
import { handleInteraction } from '../src/interactions/handle-interaction.js';
import { createTeamCreationService } from '../src/modules/teams/creation.js';
import { createTeamParticipation } from '../src/modules/teams/participation.js';
import { createTeamInvites } from '../src/modules/teams/invites.js';
import { createTeamCooldowns } from '../src/modules/teams/cooldowns.js';
import { teamCategoryName, teamFormId, validateDraft } from '../src/modules/teams/creation-rules.js';
import { createAuditService } from '../src/services/audit.js';

const id = (suffix) => `123456789012345${String(suffix).padStart(3, '0')}`;
const guildId = id(1);
const botId = id(2);
const leaderId = id(3);
const botRole = id(4);
const profession = id(5);
const existingChannel = id(6);
const staffRole = id(7);
const managedRole = id(8);
const foreignRole = id(9);
const createdRole = id(20);
const text = { name: '  Pixel   Forge  ', description: 'Um jogo\ncooperativo.', recruitment: 'open', roleIds: [profession] };
const permissions = ['ViewChannel', 'ManageChannels', 'ManageRoles', 'SendMessages', 'ReadMessageHistory', 'AttachFiles',
  'EmbedLinks', 'AddReactions', 'Connect', 'Speak'].reduce((bits, name) => bits | PermissionFlagsBits[name], 0n);

function discordError(status = 403, code = 50013) {
  return new DiscordAPIError({ message: 'Simulação local' }, code, status, 'POST', '/simulado', {});
}

function fixture(t, database, settings = {}) {
  const roles = [
    { id: guildId, name: '@everyone', position: 0, permissions: '0' },
    { id: botRole, position: 10, permissions: String(permissions) },
    { id: profession, name: 'Artista 2D', position: 2, permissions: '0' },
    { id: staffRole, name: 'Staff', position: 3, permissions: String(PermissionFlagsBits.ManageMessages) },
    { id: managedRole, name: 'Integração', managed: true, position: 4, permissions: '0' },
    { id: foreignRole, name: 'Outro servidor', guild_id: id(99), position: 4, permissions: '0' },
  ];
  const channels = [{ id: existingChannel, type: ChannelType.GuildText }];
  let nextId = 21;
  const snapshot = () => database.prepare('SELECT * FROM teams').all();
  const called = [];
  const rest = { get: t.mock.fn(async (route) => {
    if (route === Routes.guildRoles(guildId)) return [...roles];
    if (route === Routes.guildChannels(guildId)) return [...channels];
    if (route === Routes.guildMember(guildId, botId)) return { user: { id: botId, bot: true }, roles: [botRole] };
    if (route.startsWith(Routes.guildMembers(guildId))) return { user: { id: route.split('/').at(-1) }, roles: [] };
    throw new Error('Rota inesperada no teste.');
  }) };
  const writer = {
    post: t.mock.fn(async (route, { body, reason }) => {
      assert.equal(database.isTransaction, false);
      assert.match(reason, /^GADGET equipe [\da-f-]{36}$/);
      const [row] = snapshot();
      assert.equal(row.state, 'creating');
      called.push(row.creation_stage);
      if (row.creation_stage === settings.failStage) throw settings.error ?? discordError();
      if (route === Routes.guildRoles(guildId)) {
        const role = { ...body, managed: false, id: createdRole, position: settings.createdPosition ?? 1 };
        roles.push(role);
        return role;
      }
      assert.equal(row.role_id, createdRole);
      if (body.parent_id) assert.equal(row.category_id, body.parent_id);
      const channel = { ...body, id: id(nextId++), guild_id: guildId };
      channels.push(channel);
      return channel;
    }),
    put: t.mock.fn(async () => {
      assert.equal(database.isTransaction, false);
      assert.equal(database.prepare('SELECT count(*) AS n FROM team_channels').get().n, 4);
      called.push('assign_role');
      if (settings.failStage === 'assign_role') throw settings.error ?? discordError();
    }),
    delete: t.mock.fn(async (route) => {
      assert.equal(database.isTransaction, false);
      const resource = route.split('/').at(-1);
      assert.notEqual(resource, existingChannel);
      if (resource === settings.cleanupFailure) throw discordError();
      const records = route.startsWith('/channels/') ? channels : roles;
      const index = records.findIndex((item) => item.id === resource);
      assert.ok(index >= 0);
      records.splice(index, 1);
    }),
  };
  const config = {
    gatewayChannels: settings.gatewayChannels ?? (() => []),
    rest, writer, guildId, botUserId: () => botId,
    recruitmentRoleIds: [profession, staffRole, managedRole, foreignRole],
  };
  const service = createTeamCreationService(database, config);
  return { service, rest, writer, roles, channels, snapshot, called, config };
}

test('formata a categoria com letras, dígitos e espaços sem exceder o limite', () => {
  assert.equal(teamCategoryName('Teste1'), '✦ 𝗧𝗘𝗦𝗧𝗘𝟭 ✦');
  assert.equal(teamCategoryName('Café  em Ação'), '✦ 𝗖𝗔𝗙𝗘  𝗘𝗠 𝗔𝗖𝗔𝗢 ✦');
  assert.equal(teamCategoryName('Gadget'), '✦ 𝗚𝗔𝗗𝗚𝗘𝗧 ✦');
  assert.equal(teamCategoryName('A'.repeat(50)), `✦ ${'𝗔'.repeat(48)} ✦`);
});

test('valida nomes Unicode e campos opcionais, normalizando espaços e caixa', () => {
  const { draft } = validateDraft(text);
  assert.equal(draft.name, 'Pixel Forge');
  assert.equal(draft.normalizedName, 'pixel forge');
  assert.equal(draft.description, 'Um jogo\ncooperativo.');
  assert.equal(validateDraft({ ...text, name: '  Café  em Ação ' }).draft.name, 'Café em Ação');
  assert.equal(validateDraft({ ...text, description: '', roleIds: [] }).draft.description, null);
  for (const name of ['', ' a ', 'equipe<@123>', 'Equipe 🌀', 'Equipe\u202e', 'A'.repeat(51)]) {
    assert.equal(validateDraft({ ...text, name }).reason, 'invalid_name');
  }
  assert.equal(validateDraft({ ...text, description: 'A'.repeat(501) }).reason, 'invalid_description');
  assert.equal(validateDraft({ ...text, recruitment: '' }).reason, 'invalid_recruitment');
  assert.equal(validateDraft({ ...text, roleIds: [profession, profession] }).reason, 'invalid_roles');
});

test('aceita lista de cargos por vírgula e recusa configuração inválida ou com mais de 25 opções', () => {
  const env = { DISCORD_TOKEN: 'valor-de-teste', DISCORD_CLIENT_ID: botId, DISCORD_GUILD_ID: guildId };
  assert.deepEqual(readConfig({ ...env, DISCORD_TEAM_RECRUITMENT_ROLE_IDS: ` ${profession}, ${profession}, ${staffRole}` }).recruitmentRoleIds,
    [profession, staffRole]);
  assert.throws(() => readConfig({ ...env, DISCORD_TEAM_RECRUITMENT_ROLE_IDS: 'inválido' }), /DISCORD_TEAM_RECRUITMENT_ROLE_IDS/);
  assert.throws(() => readConfig({ ...env, DISCORD_TEAM_RECRUITMENT_ROLE_IDS: Array.from({ length: 26 }, (_, i) => id(50 + i)).join(',') }),
    /DISCORD_TEAM_RECRUITMENT_ROLE_IDS/);
});

test('abre modal nativo com nome e recrutamento obrigatórios e somente os cargos elegíveis', async (t) => {
  using database = openDatabase(':memory:');
  const { service, config, rest } = fixture(t, database);
  const showModal = t.mock.fn();
  const interaction = { guildId, id: id(31), channelId: existingChannel, user: { id: leaderId }, customId: 'teams:create',
    isButton: () => true, showModal, reply: t.mock.fn() };
  await handleInteraction(interaction, guildId, commands, undefined, { teamPanel: { isActive: () => true }, teamCreation: service });
  assert.equal(interaction.reply.mock.callCount(), 0);
  const body = showModal.mock.calls[0].arguments[0].toJSON();
  const [name, description, recruitment, roles] = body.components.map(({ component }) => component);
  assert.equal(body.custom_id, teamFormId);
  assert.equal(name.required, true);
  assert.equal(name.max_length, 50);
  assert.equal(description.required, false);
  assert.equal(description.style, 2);
  assert.equal(recruitment.required, true);
  assert.deepEqual(recruitment.options.map(({ value }) => value), ['open', 'closed']);
  assert.equal(roles.required, false);
  assert.deepEqual(roles.options.map(({ value }) => value), [profession]);
  const withoutRoles = createTeamCreationService(database, { ...config, recruitmentRoleIds: [] });
  await withoutRoles.openForm(interaction);
  assert.equal(showModal.mock.calls[1].arguments[0].toJSON().components.length, 3);
  assert.equal(rest.get.mock.callCount(), 1);
  assert.equal((await withoutRoles.create(guildId, leaderId, { ...text, roleIds: [] })).result, 'success');
});

test('o cooldown de entrada voluntária não impede criar uma equipe', async (t) => {
  using database = openDatabase(':memory:');
  const cooldowns = createTeamCooldowns(database);
  const restriction = cooldowns.apply(guildId, leaderId, 'voluntary_leave');
  const { service } = fixture(t, database);
  const result = await service.create(guildId, leaderId, text);
  assert.equal(result.result, 'success');
  assert.deepEqual({ ...cooldowns.active(guildId, leaderId) }, restriction);
});

test('revalida cargos profissionais, permissões e limites sem criar recursos', async (t) => {
  using database = openDatabase(':memory:');
  const { service, roles, channels, writer } = fixture(t, database);
  for (const roleId of [staffRole, managedRole, foreignRole, id(90)]) {
    assert.equal((await service.create(guildId, leaderId, { ...text, roleIds: [roleId] })).reason, 'invalid_roles');
  }
  roles.find(({ id }) => id === botRole).permissions = '0';
  assert.equal((await service.create(guildId, leaderId, text)).reason, 'bot_permissions');
  roles.find(({ id }) => id === botRole).permissions = String(permissions);
  roles.find(({ id }) => id === botRole).position = 0;
  assert.equal((await service.create(guildId, leaderId, text)).reason, 'bot_permissions');
  roles.find(({ id }) => id === botRole).position = 10;
  channels.push(...Array.from({ length: 50 }, () => ({ type: ChannelType.GuildCategory })));
  assert.equal((await service.create(guildId, leaderId, text)).reason, 'resource_limit');
  assert.equal(writer.post.mock.callCount(), 0);
});

test('cria cargo, categoria e quatro canais privados e persiste a equipe após reabrir o SQLite', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gadget-creation-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const path = join(directory, 'teams.sqlite');
  let teamId;
  {
    using db = openDatabase(path);
    const { service, writer, called } = fixture(t, db);
    const { result, team } = await service.create(guildId, leaderId, text);
    assert.equal(result, 'success');
    teamId = team.id;
    assert.deepEqual(called, ['role', 'category', 'general', 'media', 'planning', 'voice', 'assign_role']);
    const [role, category, ...children] = writer.post.mock.calls.map(({ arguments: [, { body }] }) => body);
    assert.deepEqual(role, { name: 'Pixel Forge', permissions: '0', mentionable: false, hoist: false });
    assert.equal(category.name, '✦ 𝗣𝗜𝗫𝗘𝗟 𝗙𝗢𝗥𝗚𝗘 ✦');
    assert.equal(category.type, ChannelType.GuildCategory);
    assert.deepEqual(children.map(({ name, type }) => [name, type]), [
      ['「💬・ɢᴇʀᴀʟ」', ChannelType.GuildText], ['「🖼️・ᴍɪᴅɪᴀꜱ」', ChannelType.GuildText],
      ['「📋・ᴘʟᴀɴᴇᴊᴀᴍᴇɴᴛᴏ」', ChannelType.GuildText], ['「🔊・ᴄᴀʟʟ」', ChannelType.GuildVoice],
    ]);
    assert.equal(category.permission_overwrites[0].deny, String(PermissionFlagsBits.ViewChannel));
    assert.deepEqual(category.permission_overwrites.map(({ id }) => id), [guildId, createdRole, botId]);
    assert.equal(BigInt(category.permission_overwrites[1].allow) & (PermissionFlagsBits.Administrator | PermissionFlagsBits.ManageRoles |
      PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ManageWebhooks | PermissionFlagsBits.ManageMessages |
      PermissionFlagsBits.MentionEveryone), 0n);
    for (const channel of children) {
      assert.equal(channel.parent_id, id(21));
      assert.deepEqual(channel.permission_overwrites, category.permission_overwrites);
    }
    assert.equal(writer.put.mock.callCount(), 1);
    assert.equal(writer.put.mock.calls[0].arguments[0], Routes.guildMemberRole(guildId, leaderId, createdRole));
  }
  using db = openDatabase(path);
  const row = db.prepare('SELECT * FROM teams WHERE id = ?').get(teamId);
  assert.equal(row.state, 'active');
  assert.equal(row.capacity, 6);
  assert.equal(row.description, text.description);
  assert.equal(row.leader_id, leaderId);
  assert.equal(row.role_id, createdRole);
  assert.equal(row.category_id, id(21));
  assert.match(row.created_at, /Z$/);
  assert.equal(db.prepare('SELECT user_id FROM team_members').get().user_id, leaderId);
  assert.equal(db.prepare('SELECT role_id FROM team_recruitment_roles').get().role_id, profession);
  assert.deepEqual(db.prepare('SELECT channel_id FROM team_channels ORDER BY rowid').all().map((r) => r.channel_id),
    [id(22), id(23), id(24), id(25)]);
  const restarted = fixture(t, db);
  assert.equal((await restarted.service.create(guildId, leaderId, { ...text, name: 'Outra equipe' })).reason, 'already_member');
  assert.equal((await restarted.service.create(guildId, id(30), { ...text, name: 'pixel forge' })).reason, 'duplicate_name');
  assert.throws(() => db.prepare('DELETE FROM team_members WHERE user_id = ?').run(leaderId), /FOREIGN KEY/);
  for (let i = 40; i < 46; i++) {
    db.prepare('INSERT INTO team_members VALUES (?, ?, ?, ?)').run(teamId, guildId, id(i), row.created_at);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM team_members').get().n, 7);
});

test('reservas concorrentes bloqueiam a mesma conta e o mesmo nome em conexões distintas', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gadget-creation-race-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const path = join(directory, 'teams.sqlite');
  using db = openDatabase(path);
  using second = openDatabase(path);
  const { service, config, writer } = fixture(t, db);
  const other = createTeamCreationService(second, config);
  const results = await Promise.all([
    service.create(guildId, leaderId, text),
    other.create(guildId, leaderId, { ...text, name: 'Outro Nome' }),
    other.create(guildId, id(32), text),
  ]);
  assert.equal(results[0].result, 'success');
  assert.equal(results[1].reason, 'creation_pending');
  assert.equal(results[2].reason, 'duplicate_name');
  assert.equal(writer.post.mock.callCount(), 6);
});

test('audita falha de recuperação com etapa técnica e sem copiar o formulário ou o erro da API', async (t) => {
  using db = openDatabase(':memory:');
  for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, () => {});
  const { service } = fixture(t, db, { failStage: 'voice', cleanupFailure: id(22), error: new Error('detalhe privado') });
  const record = createAuditService(db, { commands, guildId });
  const fields = new Map([['name', 'Pixel Forge'], ['description', 'texto privado'], ['recruitment', ['closed']]]);
  const interaction = {
    id: id(61), guildId, channelId: existingChannel, user: { id: leaderId }, customId: teamFormId,
    isModalSubmit: () => true, isFromMessage: () => true, deferReply: t.mock.fn(), editReply: t.mock.fn(),
    fields: { fields, getTextInputValue: (key) => fields.get(key), getStringSelectValues: (key) => fields.get(key) },
  };
  await handleInteraction(interaction, guildId, commands, record, { teamPanel: { isActive: () => true }, teamCreation: service });
  assert.match(interaction.editReply.mock.calls[0].arguments[0], /recuperação automática/);
  const row = db.prepare('SELECT * FROM audit_logs').get();
  assert.equal(row.reason, 'recovery_failed');
  assert.equal(row.team_id, db.prepare('SELECT id FROM teams').get().id);
  assert.deepEqual(JSON.parse(row.metadata), { reason: 'recovery_failed', stage: 'voice', uncertain: true, cleanupFailed: true });
});

test('reverte todas as etapas quando o Discord rejeita uma operação ou a finalização falha', async (t) => {
  for (const stage of ['role', 'category', 'general', 'media', 'planning', 'voice', 'assign_role', 'finalize']) {
    using db = openDatabase(':memory:');
    if (stage === 'finalize') db.exec("CREATE TRIGGER test_fail BEFORE UPDATE OF state ON teams WHEN NEW.state = 'active' BEGIN SELECT RAISE(ABORT, 'teste'); END");
    const { service, channels, roles, snapshot } = fixture(t, db, { failStage: stage });
    const failed = await service.create(guildId, leaderId, text);
    assert.equal(failed.result, 'failure', stage);
    assert.equal(failed.stage, stage);
    assert.equal(failed.reason, 'execution_failed');
    assert.deepEqual(snapshot(), []);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_members').get().n, 0);
    assert.deepEqual(channels.map((channel) => channel.id), [existingChannel]);
    assert.ok(!roles.some((role) => role.id === createdRole));
  }
});

test('mantém revisão e bloqueia nova criação após perda de resposta ou falha na recuperação', async (t) => {
  for (const failure of [
    { failStage: 'media', error: new Error('Resposta perdida'), expected: 'creation_incomplete' },
    { failStage: 'voice', cleanupFailure: id(22), expected: 'recovery_failed' },
  ]) {
    using db = openDatabase(':memory:');
    const { service, config, writer, snapshot, channels } = fixture(t, db, failure);
    const failed = await service.create(guildId, leaderId, text);
    assert.equal(failed.reason, failure.expected);
    const [row] = snapshot();
    assert.equal(row.state, 'needs_review');
    assert.equal(row.category_id, id(21));
    assert.ok(channels.some((channel) => channel.id === id(21)));
    assert.equal(db.prepare('SELECT channel_id FROM team_channels WHERE purpose = ?').get('general').channel_id, id(22));
    const attempts = writer.post.mock.callCount();
    const restarted = createTeamCreationService(db, config);
    assert.equal((await restarted.create(guildId, leaderId, text)).reason, 'creation_pending');
    assert.equal(writer.post.mock.callCount(), attempts);
  }
});

test('o envio do modal audita antes de confirmar em privado e rejeita painel inativo e duplicatas', async (t) => {
  using db = openDatabase(':memory:');
  const { service } = fixture(t, db);
  for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, () => {});
  const post = t.mock.fn();
  const logChannelId = id(98);
  const record = createAuditService(db, { commands, guildId, logChannelId, rest: {
    get: async () => ({ id: logChannelId, guild_id: guildId, type: ChannelType.GuildText, permission_overwrites: [{ id: guildId, type: 0, deny: '1024', allow: '0' }] }), post,
  } });
  const values = { name: text.name, description: text.description, recruitment: ['open'], roles: text.roleIds };
  let active = true;
  const context = { teamPanel: { isActive: () => active }, teamCreation: service };
  for (let i = 60; i < 63; i++) {
    const interaction = {
      id: id(i), guildId, channelId: existingChannel, user: { id: leaderId }, customId: teamFormId,
      isModalSubmit: () => true, isFromMessage: () => true,
      deferReply: t.mock.fn(), editReply: t.mock.fn(async () => {
        assert.ok(db.prepare('SELECT 1 FROM audit_logs WHERE interaction_id = ?').get(id(i)));
      }),
      fields: { fields: new Map(Object.entries(values)), getTextInputValue: (key) => values[key], getStringSelectValues: (key) => values[key] },
    };
    await handleInteraction(interaction, guildId, commands, record, context);
    assert.equal(interaction.deferReply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
    const [reply] = interaction.editReply.mock.calls[0].arguments;
    if (i === 60) {
      assert.equal(reply.flags, MessageFlags.IsComponentsV2);
      assert.deepEqual(reply.allowedMentions, { parse: [] });
      const [container] = reply.components.map((component) => component.toJSON());
      assert.ok(container.components[1].content.includes(`<@${leaderId}>`));
      assert.ok(container.components[1].content.includes(`<@&${profession}>`));
      assert.ok(container.components.at(-1).content.includes(`<#${id(25)}>`));
      assert.equal(post.mock.calls[0].arguments[1].body.components[0].components[0].content, '## ✅ Equipe criada');
    } else {
      assert.match(reply, i === 61 ? /já participa/ : /painel de equipes ativo/);
    }
    if (i === 61) active = false;
  }
  const rows = db.prepare('SELECT result, reason, metadata FROM audit_logs ORDER BY rowid').all();
  assert.deepEqual(rows.map(({ result, reason }) => [result, reason]), [
    ['success', null], ['denied', 'already_member'], ['denied', 'inactive_panel'],
  ]);
  assert.deepEqual(JSON.parse(rows[0].metadata), { name: 'Pixel Forge', recruitment: 'open' });
});

test('rollback mantém a categoria se houver filho ofuscado ou se o Gateway estiver indisponível', async (t) => {
  for (const gatewayChannels of [() => [{ id: id(98), parentId: id(21) }], () => undefined]) {
    using db = openDatabase(':memory:');
    const { service, writer, snapshot } = fixture(t, db, { failStage: 'assign_role', gatewayChannels });
    const result = await service.create(guildId, leaderId, text);
    assert.equal(result.reason, 'recovery_failed');
    assert.equal(snapshot()[0].state, 'needs_review');
    const routes = writer.delete.mock.calls.map(({ arguments: [route] }) => route);
    assert.ok(!routes.includes(Routes.channel(id(98))));
    assert.ok(!routes.includes(Routes.channel(id(21))));
  }
});

test('criação, ingresso, saída e reingresso por convite preservam o cooldown e a integridade', async (t) => {
  using db = openDatabase(':memory:');
  const { service, rest, roles } = fixture(t, db);
  const created = await service.create(guildId, leaderId, text);
  assert.equal(created.result, 'success');
  const teamId = created.team.id;
  const member = id(60);
  const now = Date.parse('2026-12-05T22:30:00.000Z');
  const writer = { get: async () => roles.find(({ id }) => id === createdRole), put: t.mock.fn(), delete: t.mock.fn() };
  const participation = createTeamParticipation(db, { guildId, writer, clock: () => now });
  const invites = createTeamInvites(db, { guildId, rest, clock: () => now });
  assert.equal((await participation.join(guildId, member, teamId)).result, 'success');
  const { joinedAt } = participation.previewLeave(guildId, member, teamId);
  const left = await participation.leave(guildId, member, teamId, joinedAt);
  assert.equal(left.result, 'success');
  assert.equal((await participation.join(guildId, member, teamId)).reason, 'active_cooldown');
  const invite = await invites.issue(leaderId, member);
  assert.equal((await participation.acceptInvite(guildId, member, invite.id)).result, 'success');
  assert.equal(db.prepare('SELECT state FROM team_invites WHERE id = ?').get(invite.id).state, 'ACCEPTED');
  assert.equal(createTeamCooldowns(db).active(guildId, member, now).expires_at, left.cooldown.expires_at);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_members').get().n, 2);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
