import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, MessageFlags, PermissionFlagsBits, Routes } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { openDatabase } from '../src/database/connection.js';
import { handleInteraction } from '../src/interactions/handle-interaction.js';
import { createManagementHandler } from '../src/interactions/team-management.js';
import { createTeamDeletion } from '../src/modules/teams/deletion.js';
import { teamCreationStore } from '../src/modules/teams/creation-store.js';
import { overwrites } from '../src/modules/teams/creation.js';
import { teamCategoryName } from '../src/modules/teams/creation-rules.js';
import { createTeamManagement } from '../src/modules/teams/management.js';
import { createTeamParticipation } from '../src/modules/teams/participation.js';
import { createTeamInvites } from '../src/modules/teams/invites.js';
import { createAuditService } from '../src/services/audit.js';

const id = (n) => String(123456789012345600n + BigInt(n));
const guild = id(1), leader = id(2), member = id(3), bot = id(4), channel = id(5), admin = id(6), role = id(7);
const teamId = '26eb5285-9e77-49fb-bbb8-5db80eb38133';
const timestamp = '2026-12-05T23:30:00.000Z';

function setup(t, db) {
  db.exec('BEGIN');
  db.prepare(`INSERT INTO teams (id,guild_id,name,normalized_name,leader_id,recruitment,state,creation_stage,role_id,category_id,created_at,updated_at)
    VALUES (?,?,?,?,?,'open','active','finalize',?,?,?,?)`).run(teamId, guild, 'Pixel Forge', 'pixel forge', leader, role, id(8), timestamp, timestamp);
  for (const userId of [leader, member]) db.prepare('INSERT INTO team_members VALUES (?,?,?,?)').run(teamId, guild, userId, timestamp);
  db.exec('COMMIT');
  const rest = { get: async (route) => route === Routes.guildRoles(guild) ? [{ id: id(9), name: 'Arte', permissions: '0' }] : { user: { id: id(10) } } };
  const management = createTeamManagement(db, { guildId: guild, rest, recruitmentRoleIds: [id(9)] });
  const teamInvites = createTeamInvites(db, { guildId: guild, rest });
  const writer = { delete: t.mock.fn(async () => assert.equal(db.isTransaction, false)) };
  const participation = createTeamParticipation(db, { guildId: guild, writer, clock: () => Date.parse(timestamp) });
  const auditRest = { get: async () => ({ id: channel, guild_id: guild, type: ChannelType.GuildText,
    permission_overwrites: [{ id: guild, type: 0, deny: String(PermissionFlagsBits.ViewChannel) }] }), post: t.mock.fn() };
  for (const level of ['info','warn','error']) t.mock.method(console, level, () => {});
  const recordAudit = createAuditService(db, { guildId: guild, logChannelId: channel, adminUserIds: [admin], commands, rest: auditRest });
  const teamManagement = createManagementHandler({ management, participation, recordAudit });
  return { management, participation, writer, teamInvites, recordAudit, teamManagement, auditRest };
}

function slash(t, number, step, actor = leader) {
  return { id: id(number), guildId: guild, user: { id: actor }, channelId: channel, commandName: 'equipe',
    isChatInputCommand: () => true, options: { getSubcommandGroup: () => null, getSubcommand: () => step,
      getUser: () => ({ id: member }), getString: () => '@everyone <@123> **motivo**' },
    deferReply: t.mock.fn(async function () { this.deferred = true; }), reply: t.mock.fn(), editReply: t.mock.fn(), showModal: t.mock.fn() };
}

function click(t, number, customId, actor = leader) {
  return { id: id(number), guildId: guild, channelId: channel, customId, user: { id: actor }, client: { user: { id: bot } },
    isButton: () => true, message: { channelId: channel, author: { id: bot }, flags: { has: (flag) => flag === MessageFlags.Ephemeral } },
    reply: t.mock.fn(), deferUpdate: t.mock.fn(), editReply: t.mock.fn() };
}

function buttons(interaction) {
  return interaction.editReply.mock.calls[0].arguments[0].components[0].toJSON().components.at(-1).components.map(({ custom_id }) => custom_id);
}

test('recrutamento abre, fecha, preserva convites e bloqueia fechamento com reserva voluntária', async (t) => {
  using db = openDatabase(':memory:');
  const { management, teamInvites } = setup(t, db);
  const invite = await teamInvites.issue(leader, id(10));
  const change = async (actor, recruitment) => management.edit(guild, actor,
    (await management.editSnapshot(guild, leader)).team,
    { name: 'Pixel Forge', description: null, recruitment, roleIds: [] });
  assert.equal((await change(member, 'closed')).reason, 'leadership_changed');
  assert.equal((await change(leader, 'closed')).recruitment, 'closed');
  assert.equal(db.prepare('SELECT state FROM team_invites WHERE id = ?').get(invite.id).state, 'PENDING');
  assert.equal((await change(leader, 'open')).recruitment, 'open');
  db.prepare(`INSERT INTO team_participation_operations (id,guild_id,user_id,team_id,role_id,kind,state,started_at)
    VALUES (?,?,?,?,?,'join','applying',?)`).run('reservation', guild, id(40), teamId, role, timestamp);
  assert.equal((await change(leader, 'closed')).reason, 'incompatible_operation');
  assert.equal(management.transfer(guild, leader, member, undefined, timestamp).reason, 'incompatible_operation');
});

test('edição preenche os valores, valida cargos e permite limpar descrição e funções', async (t) => {
  using db = openDatabase(':memory:');
  const context = setup(t, db);
  const snapshot = await context.management.editSnapshot(guild, leader);
  const draft = { name: 'Pixel Forge', description: 'Descrição atual', recruitment: 'open', roleIds: [id(9)] };
  assert.equal((await context.management.edit(guild, leader, snapshot.team, { ...draft, roleIds: [id(30)] })).reason, 'invalid_roles');
  await context.management.edit(guild, leader, snapshot.team, draft);
  const cmd = slash(t, 40, 'editar');
  await handleInteraction(cmd, guild, commands, context.recordAudit, context);
  const modal = cmd.showModal.mock.calls[0].arguments[0].toJSON();
  assert.equal(modal.components[0].component.value, 'Pixel Forge');
  assert.equal(modal.components[0].component.required, true);
  assert.equal(modal.components[1].component.value, 'Descrição atual');
  assert.equal(modal.components[2].component.required, true);
  assert.equal(modal.components[2].component.options.find(({ value }) => value === 'open').default, true);
  assert.equal(modal.components[3].component.options[0].default, true);
  const response = { ...cmd, id: id(41), isModalSubmit: () => true, customId: modal.custom_id,
    fields: { fields: new Map([['description', ''], ['roles', []]]), getTextInputValue: (key) => key === 'name' ? 'Pixel Forge' : '', getStringSelectValues: (key) => key === 'recruitment' ? ['closed'] : [] } };
  await handleInteraction(response, guild, commands, context.recordAudit, context);
  assert.deepEqual({ ...db.prepare('SELECT description, role_id, recruitment FROM teams').get() }, { description: null, role_id: role, recruitment: 'closed' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_recruitment_roles').get().n, 0);
  const auditBody = context.auditRest.post.mock.calls[0].arguments[1].body;
  assert.deepEqual(auditBody.allowed_mentions.users, []);
  assert.match(JSON.stringify(auditBody.components), /Fechado/);
});

test('expulsão só executa após confirmação, aplica cooldown e notifica apenas a lista administrativa', async (t) => {
  using db = openDatabase(':memory:');
  const context = setup(t, db);
  const denied = slash(t, 42, 'expulsar', member);
  await handleInteraction(denied, guild, commands, context.recordAudit, context);
  assert.equal(denied.reply.mock.callCount(), 1);
  const open = async () => {
    const cmd = slash(t, 43, 'expulsar');
    await context.teamManagement.command(cmd);
    return buttons(cmd);
  };
  const [unused, cancel] = await open();
  await context.teamManagement.respond(click(t, 44, cancel));
  await context.teamManagement.respond(click(t, 45, unused));
  assert.equal(context.writer.delete.mock.callCount(), 0);
  const [confirm] = await open();
  await context.teamManagement.respond(click(t, 46, confirm, member));
  await context.teamManagement.respond(click(t, 47, confirm));
  await context.teamManagement.respond(click(t, 48, confirm));
  assert.equal(context.writer.delete.mock.callCount(), 1);
  assert.equal(context.writer.delete.mock.calls[0].arguments[0], Routes.guildMemberRole(guild, member, role));
  assert.deepEqual({ ...db.prepare('SELECT reason, expires_at FROM team_cooldowns').get() }, { reason: 'expelled', expires_at: '2026-12-06T23:30:00.000Z' });
  const pings = context.auditRest.post.mock.calls.map(({ arguments: [, { body }] }) => body).filter((body) => body.allowed_mentions.users.length);
  assert.equal(pings.length, 1);
  assert.deepEqual(pings[0].allowed_mentions, { parse: [], users: [admin], roles: [], replied_user: false });
  const text = JSON.stringify(pings[0].components);
  assert.match(text, /Integrante expulso/);
  assert.ok(text.includes(`<@${admin}>`));
  assert.doesNotMatch(text, /@everyone|<@123>/);
});

test('transferência preserva vínculos, invalida convites e revoga solicitações do antigo líder', async (t) => {
  using db = openDatabase(':memory:');
  const context = setup(t, db);
  const invite = await context.teamInvites.issue(leader, id(10));
  const open = async (step, number) => {
    const cmd = slash(t, number, step);
    await context.teamManagement.command(cmd);
    return buttons(cmd);
  };
  const [expel] = await open('expulsar', 50);
  const [old, cancel] = await open('transferir-lideranca', 51);
  await context.teamManagement.respond(click(t, 52, cancel));
  await context.teamManagement.respond(click(t, 53, old));
  assert.ok(context.teamInvites.isLeader(leader));
  const [transfer] = await open('transferir-lideranca', 54);
  await Promise.all([context.teamManagement.respond(click(t, 55, transfer)), context.teamManagement.respond(click(t, 56, transfer))]);
  await context.teamManagement.respond(click(t, 57, expel));
  assert.equal(context.writer.delete.mock.callCount(), 0);
  assert.ok(context.teamInvites.isLeader(member));
  assert.ok(!context.teamInvites.isLeader(leader));
  assert.equal(db.prepare('SELECT state FROM team_invites WHERE id = ?').get(invite.id).state, 'CANCELLED');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_members').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_cooldowns').get().n, 0);
  for (const [actor, visible] of [[leader, false], [member, true]]) {
    const help = { ...slash(t, 58, '', actor), commandName: 'help', options: undefined };
    await handleInteraction(help, guild, commands, undefined, context);
    const helpText = JSON.stringify(help.reply.mock.calls[0].arguments[0]);
    assert.equal(helpText.includes('/equipe transferir-lideranca'), visible);
    assert.equal(helpText.includes('/equipe editar'), visible);
    assert.equal(helpText.includes('/equipe recrutamento'), false);
  }
  const newExpulsion = slash(t, 90, 'expulsar', member);
  newExpulsion.options.getUser = () => ({ id: leader });
  await handleInteraction(newExpulsion, guild, commands, context.recordAudit, context);
  await context.teamManagement.respond(click(t, 91, buttons(newExpulsion)[0], member));
  assert.equal(context.writer.delete.mock.calls[0].arguments[0], Routes.guildMemberRole(guild, leader, role));
  assert.equal(db.prepare('SELECT leader_id FROM teams').get().leader_id, member);
  assert.equal(db.prepare('SELECT reason FROM team_cooldowns WHERE user_id = ?').get(leader).reason, 'expelled');
});

test('falha incerta no Discord mantém vínculo e reserva e não notifica administradores', async (t) => {
  using db = openDatabase(':memory:');
  const context = setup(t, db);
  context.writer.delete.mock.mockImplementation(async () => { throw new Error('timeout'); });
  const cmd = slash(t, 60, 'expulsar');
  await context.teamManagement.command(cmd);
  await context.teamManagement.respond(click(t, 61, buttons(cmd)[0]));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_members').get().n, 2);
  assert.equal(db.prepare('SELECT state FROM team_participation_operations').get().state, 'needs_review');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_cooldowns').get().n, 0);
  assert.equal(context.auditRest.post.mock.calls.some(({ arguments: [, { body }] }) => body.allowed_mentions.users.length > 0), false);
});

function renameSetup(t, db) {
  const context = setup(t, db);
  const categoryId = id(8);
  const botRole = { id: id(95), position: 10, permissions: String(PermissionFlagsBits.ManageRoles | PermissionFlagsBits.ManageChannels) };
  let discordRole = { id: role, position: 1, permissions: '0', managed: false, mentionable: false, name: 'Pixel Forge' };
  let category = { id: categoryId, guild_id: guild, type: ChannelType.GuildCategory,
    name: teamCategoryName('Pixel Forge'), permission_overwrites: overwrites(guild, role, bot) };
  const faults = { afterPatch: async () => {} };
  const writer = {
    async get(route) {
      assert.equal(db.isTransaction, false);
      if (route === Routes.guildRoles(guild)) return [botRole, discordRole];
      if (route === Routes.guildMember(guild, bot)) return { user: { id: bot }, roles: [botRole.id] };
      assert.equal(route, Routes.channel(categoryId));
      return category;
    },
    patch: t.mock.fn(async (route, { body }) => {
      assert.equal(db.isTransaction, false);
      assert.deepEqual(Object.keys(body), ['name']);
      let resource;
      if (route === Routes.guildRole(guild, role)) resource = discordRole = { ...discordRole, ...body };
      else {
        assert.equal(route, Routes.channel(categoryId));
        resource = category = { ...category, ...body };
      }
      await faults.afterPatch(route);
      return resource;
    }),
  };
  const management = createTeamManagement(db, { rest: writer, writer, guildId: guild, botUserId: () => bot });
  const teamManagement = createManagementHandler({ management, participation: context.participation, recordAudit: context.recordAudit });
  return { ...context, writer, faults, management, teamManagement, botRole };
}

const renameDraft = { name: 'Dream Studios', description: 'Nova descrição', recruitment: 'closed', roleIds: [] };
const renameSource = { interactionId: id(97), channelId: channel };

test('formulário renomeia cargo e categoria por ID e notifica apenas administradores', async (t) => {
  using db = openDatabase(':memory:');
  const context = renameSetup(t, db);
  db.prepare("INSERT INTO team_channels VALUES (?, ?, 'general')").run(teamId, id(93));
  const cmd = slash(t, 94, 'editar');
  await handleInteraction(cmd, guild, commands, context.recordAudit, context);
  const result = { ...cmd, id: renameSource.interactionId, isModalSubmit: () => true,
    customId: cmd.showModal.mock.calls[0].arguments[0].toJSON().custom_id,
    fields: { fields: new Map([['description', true]]), getTextInputValue: (key) => renameDraft[key],
      getStringSelectValues: () => ['closed'] } };
  await handleInteraction(result, guild, commands, context.recordAudit, context);
  assert.deepEqual(context.writer.patch.mock.calls.map(({ arguments: [route, { body }] }) => [route, body.name]), [
    [Routes.guildRole(guild, role), 'Dream Studios'], [Routes.channel(id(8)), '✦ 𝗗𝗥𝗘𝗔𝗠 𝗦𝗧𝗨𝗗𝗜𝗢𝗦 ✦'],
  ]);
  const team = db.prepare('SELECT * FROM teams').get();
  assert.equal(team.name, 'Dream Studios');
  assert.equal(team.description, 'Nova descrição');
  assert.equal(team.recruitment, 'closed');
  assert.equal(team.id, teamId);
  assert.equal(team.role_id, role);
  assert.equal(team.category_id, id(8));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_members').get().n, 2);
  assert.equal(db.prepare('SELECT channel_id FROM team_channels').get().channel_id, id(93));
  const notices = context.auditRest.post.mock.calls.map(({ arguments: [, { body }] }) => body);
  assert.equal(notices.length, 1);
  assert.deepEqual(notices[0].allowed_mentions, { parse: [], users: [admin], roles: [], replied_user: false });
  assert.match(JSON.stringify(notices[0].components), /Equipe renomeada.*Pixel Forge.*Dream Studios.*BRT/);
  const snapshot = await context.management.editSnapshot(guild, leader);
  await context.management.edit(guild, leader, snapshot.team, { ...renameDraft, description: 'Outra descrição' });
  assert.equal(context.writer.patch.mock.callCount(), 2);
});

test('renomeação reserva nome contra criações, outras edições e exclusão', async (t) => {
  using db = openDatabase(':memory:');
  const context = renameSetup(t, db);
  const snapshot = await context.management.editSnapshot(guild, leader);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  context.faults.afterPatch = async (route) => {
    if (route === Routes.guildRole(guild, role)) { entered.resolve(); await release.promise; }
  };
  const apply = context.management.edit(guild, leader, snapshot.team, renameDraft, renameSource);
  await entered.promise;
  try {
    assert.equal(teamCreationStore(db).reserve(guild, id(100), {
      ...renameDraft, normalizedName: 'dream studios',
    }).reason, 'duplicate_name');
    assert.equal((await context.management.edit(guild, leader, snapshot.team, renameDraft, renameSource)).reason, 'leadership_changed');
    const deletion = createTeamDeletion(db, { guildId: guild, adminUserIds: [admin] });
    assert.equal(deletion.preview({ guild, actor: admin, mode: 'admin', target: teamId, motive: 'Teste' }).reason, 'deletion_missing');
  } finally { release.resolve(); }
  assert.equal((await apply).newName, 'Dream Studios');
});

test('reconcilia resposta perdida sem repetir alterações já aplicadas', async (t) => {
  using db = openDatabase(':memory:');
  const { management, faults, writer, botRole } = renameSetup(t, db);
  const { team } = await management.editSnapshot(guild, leader);
  assert.equal((await management.edit(guild, member, team, renameDraft, renameSource)).reason, 'leadership_changed');
  const reserved = teamCreationStore(db).reserve(guild, id(101), { ...renameDraft, normalizedName: 'dream studios' });
  assert.ok(reserved.id);
  assert.equal((await management.edit(guild, leader, team, renameDraft, renameSource)).reason, 'duplicate_name');
  teamCreationStore(db).release(reserved.id);
  faults.afterPatch = async (route) => {
    if (route === Routes.channel(id(8))) throw new Error('Resposta simulada perdida.');
  };
  assert.equal((await management.edit(guild, leader, team, renameDraft, renameSource)).result, 'failure');
  const pending = db.prepare('SELECT * FROM team_renames').get();
  assert.equal(pending.state, 'needs_review');
  assert.ok(pending.role_confirmed_at);
  assert.equal(pending.category_confirmed_at, null);
  assert.equal(db.prepare('SELECT name FROM teams').get().name, 'Pixel Forge');

  const resumed = createTeamManagement(db, { writer, guildId: guild, botUserId: () => bot });
  botRole.permissions = '0';
  assert.equal((await resumed.recoverRename(teamId)).reason, 'rename_resources');
  botRole.permissions = String(PermissionFlagsBits.ManageRoles | PermissionFlagsBits.ManageChannels);
  assert.equal((await resumed.recoverRename(teamId)).newName, 'Dream Studios');
  assert.equal(writer.patch.mock.callCount(), 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_renames').get().n, 0);
});
