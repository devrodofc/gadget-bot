import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, MessageFlags, PermissionFlagsBits, Routes } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { openDatabase } from '../src/database/connection.js';
import { handleInteraction } from '../src/interactions/handle-interaction.js';
import { createManagementHandler } from '../src/interactions/team-management.js';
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
  assert.equal(management.recruitment(guild, member, 'closed').reason, 'leadership_changed');
  assert.equal(management.recruitment(guild, leader, 'closed').recruitment, 'closed');
  assert.equal(db.prepare('SELECT state FROM team_invites WHERE id = ?').get(invite.id).state, 'PENDING');
  assert.equal(management.recruitment(guild, leader, 'open').recruitment, 'open');
  db.prepare(`INSERT INTO team_participation_operations (id,guild_id,user_id,team_id,role_id,kind,state,started_at)
    VALUES (?,?,?,?,?,'join','applying',?)`).run('reservation', guild, id(40), teamId, role, timestamp);
  assert.equal(management.recruitment(guild, leader, 'closed').reason, 'incompatible_operation');
  assert.equal(management.transfer(guild, leader, member, undefined, timestamp).reason, 'incompatible_operation');
});

test('edição preenche os valores, valida cargos e permite limpar descrição e funções', async (t) => {
  using db = openDatabase(':memory:');
  const context = setup(t, db);
  const snapshot = await context.management.editSnapshot(guild, leader);
  assert.equal((await context.management.edit(guild, leader, snapshot.team, 'x', [id(30)])).reason, 'invalid_roles');
  await context.management.edit(guild, leader, snapshot.team, 'Descrição atual', [id(9)]);
  const cmd = slash(t, 40, 'editar');
  await handleInteraction(cmd, guild, commands, context.recordAudit, context);
  const modal = cmd.showModal.mock.calls[0].arguments[0].toJSON();
  assert.equal(modal.components[0].component.value, 'Descrição atual');
  assert.equal(modal.components[1].component.options[0].default, true);
  const response = { ...cmd, id: id(41), isModalSubmit: () => true, customId: modal.custom_id,
    fields: { fields: new Map([['description', ''], ['roles', []]]), getTextInputValue: () => '', getStringSelectValues: () => [] } };
  await handleInteraction(response, guild, commands, context.recordAudit, context);
  assert.deepEqual({ ...db.prepare('SELECT description, role_id FROM teams').get() }, { description: null, role_id: role });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_recruitment_roles').get().n, 0);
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
    assert.equal(JSON.stringify(help.reply.mock.calls[0].arguments[0]).includes('/equipe transferir-lideranca'), visible);
  }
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
