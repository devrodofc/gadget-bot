import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChannelType, DiscordAPIError, MessageFlags, Routes } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { handleInteraction } from '../src/interactions/handle-interaction.js';
import { openDatabase } from '../src/database/connection.js';
import { createTeamCooldowns } from '../src/modules/teams/cooldowns.js';
import { createTeamInvites } from '../src/modules/teams/invites.js';
import { createTeamParticipation } from '../src/modules/teams/participation.js';
import { createAuditService } from '../src/services/audit.js';

const id = (n) => String(123456789012345600n + BigInt(n));
const guild = id(1), leader = id(2), guest = id(3), rival = id(4), bot = id(5), channel = id(6);
const teamId = '26eb5285-9e77-49fb-bbb8-5db80eb38133';
const otherTeam = '6380c23e-c8e2-4904-b88b-63fd6bf561ba';
const now = Date.parse('2026-12-05T22:00:00.000Z');

function seed(db, { capacity = 6, second = false } = {}) {
  const date = new Date(now).toISOString();
  db.exec('BEGIN');
  const insert = db.prepare(`INSERT INTO teams (id,guild_id,name,normalized_name,leader_id,recruitment,capacity,state,creation_stage,
    role_id,category_id,created_at,updated_at) VALUES (?,?,?,?,?,'closed',?,'active','finalize',?,?,?,?)`);
  const member = db.prepare('INSERT INTO team_members VALUES (?,?,?,?)');
  insert.run(teamId, guild, 'Pixel Forge', 'pixel forge', leader, capacity, id(10), id(11), date, date);
  member.run(teamId, guild, leader, date);
  if (second) {
    insert.run(otherTeam, guild, 'Outra equipe', 'outra equipe', id(12), 6, id(13), id(14), date, date);
    member.run(otherTeam, guild, id(12), date);
  }
  db.exec('COMMIT');
}

function setup(t, db, clock = () => now) {
  const rest = { get: t.mock.fn(async (route) => ({ user: { id: route.split('/').at(-1), bot: route.endsWith(bot) } })) };
  const writer = {
    get: async (route) => ({ id: route.split('/').at(-1), permissions: '0', managed: false, mentionable: false }), put: t.mock.fn(async () => assert.equal(db.isTransaction, false)) };
  return { teamInvites: createTeamInvites(db, { rest, guildId: guild, clock }),
    participation: createTeamParticipation(db, { writer, guildId: guild, clock }), writer, rest };
}

const state = (db, invite) => db.prepare('SELECT state FROM team_invites WHERE id = ?').get(invite).state;

test('líder envia convite único de 48 horas em equipe fechada; integrante, bot ou usuário com equipe são bloqueados', async (t) => {
  using db = openDatabase(':memory:');
  seed(db, { second: true });
  const { teamInvites } = setup(t, db);
  assert.equal((await teamInvites.issue(rival, guest)).reason, 'invite_leader');
  assert.equal((await teamInvites.issue(leader, bot)).reason, 'invite_bot');
  assert.equal((await teamInvites.issue(leader, id(12))).reason, 'already_member');
  const issued = await teamInvites.issue(leader, guest);
  assert.equal(issued.team.recruitment, 'closed');
  assert.equal(db.prepare('SELECT expires_at FROM team_invites').get().expires_at, '2026-12-07T22:00:00.000Z');
  assert.equal((await teamInvites.issue(leader, guest)).reason, 'invite_duplicate');
});

test('aceite usa a reserva existente, ignora cooldown e recrutamento e cancela convites incompatíveis', async (t) => {
  using db = openDatabase(':memory:');
  seed(db, { second: true });
  const { teamInvites, participation, writer } = setup(t, db);
  const cooldowns = createTeamCooldowns(db);
  cooldowns.apply(guild, guest, 'voluntary_leave', now);
  const invite = await teamInvites.issue(leader, guest);
  const other = await teamInvites.issue(id(12), guest);
  assert.equal((await participation.acceptInvite(guild, rival, invite.id)).reason, 'invite_invalid');
  const response = await participation.acceptInvite(guild, guest, invite.id);
  assert.equal(response.result, 'success');
  assert.equal(writer.put.mock.calls[0].arguments[0], Routes.guildMemberRole(guild, guest, id(10)));
  assert.equal(state(db, invite.id), 'ACCEPTED');
  assert.equal(state(db, other.id), 'CANCELLED');
  assert.ok(cooldowns.active(guild, guest, now));
  assert.equal((await participation.acceptInvite(guild, guest, invite.id)).reason, 'invite_invalid');
  assert.equal(writer.put.mock.callCount(), 1);
});

test('aceites concorrentes respeitam a última vaga, impedem recusa durante a operação e persistem a reserva incerta', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gadget-invites-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const path = join(directory, 'invites.sqlite');
  let firstId;
  {
    using db = openDatabase(path);
    using second = openDatabase(path);
    seed(db, { capacity: 2 });
    const first = setup(t, db);
    const parallel = setup(t, second);
    const a = await first.teamInvites.issue(leader, guest);
    const b = await first.teamInvites.issue(leader, rival);
    firstId = a.id;
    const started = Promise.withResolvers(), end = Promise.withResolvers();
    first.writer.put.mock.mockImplementation(async () => { started.resolve(); await end.promise; throw new Error('timeout'); });
    const operation = first.participation.acceptInvite(guild, guest, a.id);
    await started.promise;
    try {
      assert.equal((await parallel.participation.acceptInvite(guild, rival, b.id)).reason, 'team_full');
      assert.equal(parallel.teamInvites.decline(guest, a.id).reason, 'participation_pending');
      assert.equal(parallel.writer.put.mock.callCount(), 0);
      assert.equal(state(db, a.id), 'PENDING');
    } finally {
      end.resolve();
      assert.equal((await operation).reason, 'participation_review');
    }
  }
  using reopened = openDatabase(path);
  const { participation, writer } = setup(t, reopened);
  assert.equal(reopened.prepare('SELECT invite_id FROM team_participation_operations').get().invite_id, firstId);
  assert.equal((await participation.acceptInvite(guild, guest, firstId)).reason, 'participation_pending');
  assert.equal(writer.put.mock.callCount(), 0);
});

test('expira no limite exato, permite novo convite e recusa sem cooldown; vínculo adquirido impede aceite', async (t) => {
  using db = openDatabase(':memory:');
  seed(db, { second: true });
  let time = now;
  const { teamInvites, participation } = setup(t, db, () => time);
  const first = await teamInvites.issue(leader, guest);
  time += 172_800_000;
  assert.equal((await participation.acceptInvite(guild, guest, first.id)).reason, 'invite_expired');
  assert.equal(state(db, first.id), 'EXPIRED');
  const next = await teamInvites.issue(leader, guest);
  assert.equal(teamInvites.decline(rival, next.id).reason, 'invite_invalid');
  assert.ok(teamInvites.decline(guest, next.id).invite);
  assert.equal(state(db, next.id), 'DECLINED');
  assert.equal(createTeamCooldowns(db).active(guild, guest, time), undefined);
  const third = await teamInvites.issue(leader, guest);
  db.prepare('INSERT INTO team_members VALUES (?,?,?,?)').run(otherTeam, guild, guest, new Date(time).toISOString());
  assert.equal((await participation.acceptInvite(guild, guest, third.id)).reason, 'already_member');
});

test('comando preserva convite com DM desativada, registra auditoria e mostra convite privado na Central', async (t) => {
  using db = openDatabase(':memory:');
  seed(db);
  for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, () => {});
  const context = setup(t, db);
  const audit = createAuditService(db, { commands, guildId: guild });
  const command = { id: id(91), guildId: guild, channelId: channel, user: { id: leader },
    isChatInputCommand: () => true, commandName: 'equipe', options: { getSubcommandGroup: () => null, getSubcommand: () => 'convidar', getUser: () => ({ id: guest }) },
    reply: t.mock.fn(), deferReply: t.mock.fn(), editReply: t.mock.fn() };
  const inviteWriter = { post: t.mock.fn(async (route) => {
    if (route === Routes.userChannels()) {
      const { id: inviteId } = db.prepare('SELECT id FROM team_invites').get();
      assert.equal(db.prepare("SELECT operation_id FROM audit_operation_intents WHERE kind = 'team.invite.delivery'").get().operation_id,
        inviteId);
      return { id: id(44), type: ChannelType.DM, recipients: [{ id: guest }] };
    }
    throw new DiscordAPIError({ message: 'DM bloqueada' }, 50007, 403, 'POST', '/simulado', {});
  }) };
  await handleInteraction({ ...command, id: id(92), user: { id: rival } }, guild, commands, audit, { ...context, inviteWriter });
  assert.equal(inviteWriter.post.mock.callCount(), 0);
  await handleInteraction(command, guild, commands, audit, { ...context, inviteWriter });
  assert.equal(command.deferReply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
  assert.match(command.editReply.mock.calls[0].arguments[0], /permanece disponível/);
  assert.equal((await context.teamInvites.list(guest)).entries.length, 1);
  const button = { id: id(93), guildId: guild, channelId: channel, user: { id: guest }, isButton: () => true,
    customId: 'teams:mine', deferReply: t.mock.fn(), editReply: t.mock.fn() };
  await handleInteraction(button, guild, commands, audit, { ...context, teamPanel: { isActive: () => true }, teamQueries: { mine: async () => ({ state: 'none' }) } });
  const payload = JSON.stringify(button.editReply.mock.calls[0].arguments[0]);
  assert.match(payload, /Convites de equipe/);
  assert.doesNotMatch(payload, /<#/);
  const acceptId = button.editReply.mock.calls[0].arguments[0].components[0].toJSON().components.at(-1).components[0].custom_id;
  const accept = { ...button, id: id(94), customId: acceptId, client: { user: { id: bot } },
    message: { channelId: channel, author: { id: bot }, flags: { has: (flag) => flag === MessageFlags.Ephemeral } },
    reply: t.mock.fn(), editReply: t.mock.fn() };
  await handleInteraction({ ...accept, id: id(95), user: { id: rival } }, guild, commands, audit, context);
  assert.equal(context.writer.put.mock.callCount(), 0);
  await handleInteraction(accept, guild, commands, audit, { ...context, teamQueries: { availableChannels: async () => [{ channel_id: id(41), purpose: 'general' }] } });
  assert.match(JSON.stringify(accept.editReply.mock.calls[0].arguments[0]), /Você entrou na equipe/);
  assert.equal(state(db, db.prepare('SELECT id FROM team_invites').get().id), 'ACCEPTED');
  const recorded = db.prepare('SELECT action FROM audit_logs').all().map(({ action }) => action);
  assert.ok(recorded.includes('team.invite.send') && recorded.includes('team.invite.delivery') && recorded.includes('team.invite.accept'));
  const delivery = db.prepare("SELECT operation_id, result FROM audit_logs WHERE action = 'team.invite.delivery'").get();
  assert.equal(delivery.result, 'failure');
  assert.equal(delivery.operation_id, db.prepare('SELECT id FROM team_invites').get().id);
});

test('recusa definitiva da API libera a reserva sem aceitar o convite e equipe lotada impede emissão', async (t) => {
  using db = openDatabase(':memory:');
  seed(db, { capacity: 1 });
  const { teamInvites, participation, writer } = setup(t, db);
  assert.equal((await teamInvites.issue(leader, guest)).reason, 'team_full');
  db.prepare('UPDATE teams SET capacity = 2 WHERE id = ?').run(teamId);
  const invite = await teamInvites.issue(leader, guest);
  writer.put.mock.mockImplementation(async () => { throw new DiscordAPIError({ message: 'Recusado' }, 50013, 403, 'PUT', '/simulado', {}); });
  assert.equal((await participation.acceptInvite(guild, guest, invite.id)).reason, 'role_change_failed');
  assert.equal(state(db, invite.id), 'PENDING');
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM team_participation_operations').get().total, 0);
});
