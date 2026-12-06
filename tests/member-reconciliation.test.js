import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChannelType, DiscordAPIError, MessageFlags, PermissionFlagsBits, Routes } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { openDatabase } from '../src/database/connection.js';
import { createAdminInterventionHandler } from '../src/interactions/admin-interventions.js';
import { handleInteraction } from '../src/interactions/handle-interaction.js';
import { createAdminInterventions } from '../src/modules/teams/admin-interventions.js';
import { teamChannels } from '../src/modules/teams/creation-rules.js';
import { createDeletionStore } from '../src/modules/teams/deletion-store.js';
import { createTeamInvites } from '../src/modules/teams/invites.js';
import { createTeamManagement } from '../src/modules/teams/management.js';
import { createTeamParticipation } from '../src/modules/teams/participation.js';
import { createTeamQueries } from '../src/modules/teams/queries.js';
import { createMemberReconciliation } from '../src/modules/teams/reconciliation.js';
import { createAuditService } from '../src/services/audit.js';
import { myTeamMessage } from '../src/templates/team-queries.js';

const id = (n) => String(123456789012345600n + BigInt(n));
const guildId = id(1), admin = id(2), leader = id(3), player = id(4), visitor = id(5), bot = id(6);
const role = id(7), category = id(8), logChannel = id(9), general = id(10), botRole = id(20);
const teamId = randomUUID();
const time = Date.parse('2026-11-01T12:00:00.000Z');
const linked = new Date(time - 100_000).toISOString();
const serverJoin = new Date(time - 200_000).toISOString();
const request = { guild: guildId, actor: admin, user: leader, teamId, successor: player, kind: 'leave', motive: 'Saiu do servidor' };

function seed(db, members) {
  db.exec('BEGIN');
  db.prepare(`INSERT INTO teams (id,guild_id,name,normalized_name,leader_id,recruitment,state,creation_stage,
    capacity,role_id,category_id,created_at,updated_at) VALUES (?,?, 'Pixel Forge', 'pixel forge', ?, 'open', 'active', 'finalize', 2, ?, ?, ?, ?)`)
    .run(teamId, guildId, leader, role, category, linked, linked);
  for (const user of [leader, ...members]) db.prepare('INSERT INTO team_members VALUES (?,?,?,?)').run(teamId, guildId, user, linked);
  teamChannels.forEach(({ purpose }, index) => db.prepare('INSERT INTO team_channels VALUES (?,?,?)').run(teamId, id(10 + index), purpose));
  db.exec('COMMIT');
}

function discordError(code, status) {
  return new DiscordAPIError({ message: 'detalhes internos simulados' }, code, status, 'GET', '/member', {});
}

function setup(t, db, { members = [player], prepare = true } = {}) {
  if (prepare) seed(db, members);
  const present = new Map([leader, ...members, visitor, bot].map((user) =>
    [user, { user: { id: user, bot: user === bot }, joined_at: serverJoin, roles: user === bot ? [botRole] : user === visitor ? [] : [role] }]));
  const roles = [{ id: role, position: 1, permissions: '0', managed: false, mentionable: false },
    { id: botRole, position: 2, permissions: String(PermissionFlagsBits.ManageRoles) }];
  const flags = { private: true, teamPrivate: true, ready: true };
  const rest = {
    get: t.mock.fn(async (route) => {
      assert.equal(db.isTransaction, false);
      if (route === Routes.channel(logChannel)) return {
        id: logChannel, guild_id: guildId, type: ChannelType.GuildText,
        permission_overwrites: flags.private ? [{ id: guildId, type: 0, allow: '0', deny: '1024' }] : [],
      };
      if (route === Routes.guildRoles(guildId)) return roles;
      if (route === Routes.guildRole(guildId, role)) return roles[0];
      if (route === Routes.guildChannels(guildId)) return [];
      const user = route.split('/').at(-1);
      const member = present.get(user);
      if (typeof member === 'function') return member();
      if (member) return member;
      throw discordError(10007, 404);
    }),
    post: t.mock.fn(async () => assert.equal(db.isTransaction, false)),
  };
  const writer = { get: rest.get, put: t.mock.fn(), delete: t.mock.fn() };
  const adminUserIds = [admin];
  const recordAudit = createAuditService(db, { guildId, adminUserIds, rest, logChannelId: logChannel, commands });
  const clock = () => time;
  const reconcile = createMemberReconciliation(db, { guildId, rest, recordAudit, clock,
    checkTeamPrivacy: async () => flags.teamPrivate ? undefined : 'canal público', available: () => flags.ready });
  const participation = createTeamParticipation(db, { guildId, writer, clock });
  const interventions = createAdminInterventions(db, { guildId, adminUserIds, participation, rest, botUserId: () => bot, clock });
  const teamInterventions = createAdminInterventionHandler({ interventions, recordAudit });
  const teamInvites = createTeamInvites(db, { guildId, rest, clock });
  const management = createTeamManagement(db, { guildId, rest, writer });
  const queries = createTeamQueries(db, { rest, guildId });
  const bindings = () => db.prepare('SELECT user_id FROM team_members ORDER BY user_id').all().map((r) => r.user_id);
  const team = () => db.prepare('SELECT * FROM teams').get();
  const cooldown = (user) => db.prepare('SELECT * FROM team_cooldowns WHERE user_id = ?').get(user);
  const audit = () => db.prepare('SELECT * FROM audit_logs ORDER BY rowid').all();
  return { present, rest, writer, flags, reconcile, recordAudit, participation, interventions, teamInterventions,
    teamInvites, management, queries, bindings, team, cooldown, audit, adminUserIds };
}

test('saída comum libera vaga, aplica 24 horas e mantém o vínculo encerrado após retorno e eventos repetidos', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  assert.equal((await c.participation.join(guildId, visitor, teamId)).reason, 'team_full');
  c.reconcile.memberRemoved(id(40), player);
  assert.deepEqual(c.bindings(), [leader, player]);
  c.reconcile.memberRemoved(guildId, player);
  c.reconcile.memberRemoved(guildId, player);
  assert.deepEqual(c.bindings(), [leader]);
  const cooldown = c.cooldown(player);
  assert.equal(cooldown.reason, 'guild_departure');
  assert.equal(Date.parse(cooldown.expires_at) - Date.parse(cooldown.started_at), 86_400_000);
  assert.equal(c.writer.delete.mock.callCount(), 0);
  assert.equal(c.rest.post.mock.callCount(), 0);
  assert.deepEqual(c.audit().map(({ action }) => action), ['departure', 'removal', 'cooldown'].map((action) => `team.reconcile.${action}`));
  await c.reconcile.publish();
  await c.reconcile.publish();
  assert.equal(c.rest.post.mock.callCount(), 3);
  c.present.get(player).roles = [];
  await c.reconcile.scan();
  assert.deepEqual(c.bindings(), [leader]);
  assert.equal((await c.participation.join(guildId, player, teamId)).reason, 'active_cooldown');
  assert.equal((await c.participation.join(guildId, visitor, teamId)).result, 'success');
  assert.deepEqual(c.bindings(), [leader, visitor]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_channels').get().n, 4);
});

test('saída e auditoria automática são atômicas e os eventos rejeitam campos de identidade simulados', (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  db.exec(`CREATE TRIGGER fail_audit BEFORE INSERT ON audit_logs WHEN NEW.action = 'team.reconcile.cooldown'
    BEGIN SELECT RAISE(ABORT, 'falha simulada'); END;`);
  assert.throws(() => c.reconcile.memberRemoved(guildId, player), /falha simulada/);
  assert.deepEqual(c.bindings(), [leader, player]);
  assert.equal(c.cooldown(player), undefined);
  assert.equal(c.audit().length, 0);
  assert.equal(c.rest.post.mock.callCount(), 0);
  db.exec('DROP TRIGGER fail_audit');
  const event = {
    action: 'team.reconcile.failure', origin: 'automatic', result: 'failure', automaticKey: 'a'.repeat(64),
    guildId, targetUserId: player, teamId,
    metadata: { name: 'Pixel Forge', occupied: 2, capacity: 2, leadership: 'registered',
      reason: 'presence_unknown', privateMessage: 'texto privado', token: 'segredo' },
  };
  db.exec('BEGIN');
  for (const field of ['interactionId', 'actorUserId', 'channelId']) {
    assert.throws(() => c.recordAudit.persist({ ...event, [field]: id(60) }), /inválido/);
  }
  c.recordAudit.persist(event);
  c.recordAudit.persist(event);
  db.exec('COMMIT');
  const [row] = c.audit();
  assert.equal(c.audit().length, 1);
  assert.deepEqual([row.interaction_id, row.actor_user_id, row.channel_id], [null, null, null]);
  assert.doesNotMatch(row.metadata, /texto privado|segredo/);
});

test('líder ausente bloqueia liderança e ingresso, avisa os integrantes e continua em revisão após retorno', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  db.exec('UPDATE teams SET capacity = 3');
  const expected = c.management.targetFor(guildId, leader, player);
  const invite = await c.teamInvites.issue(leader, visitor);
  c.present.delete(leader);
  c.reconcile.memberRemoved(guildId, leader);
  c.reconcile.memberRemoved(guildId, leader);
  assert.deepEqual(c.bindings(), [leader, player]);
  assert.ok(c.team().leadership_review_at);
  assert.equal(c.team().state, 'active');
  assert.equal(c.teamInvites.isLeader(leader), false);
  assert.equal((await c.teamInvites.list(visitor)).entries.length, 0);
  assert.equal((await c.teamInvites.issue(leader, visitor)).reason, 'invite_leader');
  assert.equal((await c.participation.acceptInvite(guildId, visitor, invite.id)).reason, 'leadership_review');
  assert.equal((await c.participation.join(guildId, visitor, teamId)).reason, 'leadership_review');
  assert.equal(c.management.transfer(guildId, leader, player, expected.team, expected.joinedAt).reason, 'leadership_changed');
  assert.equal((await c.management.editSnapshot(guildId, leader)).reason, 'leadership_changed');
  assert.match(JSON.stringify(myTeamMessage(await c.queries.mine(player), player)), /aguarda decisão da administração/);
  assert.equal((await c.queries.browse()).total, 0);

  await c.reconcile.publish();
  await c.reconcile.publish();
  const posts = c.rest.post.mock.calls.map(({ arguments: args }) => args);
  const [review] = posts.filter(([, { body }]) => body.allowed_mentions.users?.length);
  assert.equal(review[0], Routes.channelMessages(logChannel));
  assert.deepEqual(review[1].body.allowed_mentions.users, [admin]);
  assert.match(JSON.stringify(review[1].body.components), /Pixel Forge.*2\/3.*BRT/);
  assert.equal(posts.filter(([route]) => route === Routes.channelMessages(general)).length, 1);

  c.present.set(leader, { user: { id: leader }, roles: [], joined_at: new Date(time).toISOString() });
  await c.reconcile.scan();
  assert.ok(c.team().leadership_review_at);
  assert.equal(c.teamInvites.isLeader(leader), false);
  assert.equal((await c.interventions.execute(request, c.interventions.preview(request), { interactionId: id(60), channelId: logChannel })).result, 'success');
  assert.equal(c.team().leader_id, player);
  assert.equal(c.team().leadership_review_at, null);
  assert.equal(c.cooldown(leader).reason, 'guild_departure');
  assert.equal(c.writer.delete.mock.callCount(), 0);
  assert.equal(db.prepare('SELECT state FROM team_invites WHERE id = ?').get(invite.id).state, 'CANCELLED');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('líder sozinho preserva recursos e só permite exclusão pela via administrativa existente', (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db, { members: [] });
  c.reconcile.memberRemoved(guildId, leader);
  assert.deepEqual(c.bindings(), [leader]);
  assert.equal(c.interventions.preview({ ...request, successor: undefined }).reason, 'admin_last_leader');
  const deletion = createDeletionStore(db, guildId);
  assert.equal(deletion.snapshot({ mode: 'leader', actor: leader }).reason, 'deletion_review');
  assert.equal(deletion.snapshot({ mode: 'admin', actor: admin, target: teamId }).resources.length, 6);
  assert.equal(c.writer.delete.mock.callCount(), 0);
});

test('reinicialização verifica apenas vínculos, distingue ausência de falhas e detecta novo ingresso no Discord', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  c.flags.ready = false;
  await c.reconcile.scan();
  assert.equal(c.rest.get.mock.callCount(), 0);
  c.flags.ready = true;
  for (const [code, status] of [[10004, 404], [50013, 403], [0, 429], [0, 503]]) {
    c.present.set(player, () => { throw discordError(code, status); });
    await c.reconcile.scan();
    assert.deepEqual(c.bindings(), [leader, player]);
  }
  c.present.set(player, () => { throw new Error('timeout simulado'); });
  await c.reconcile.scan();
  assert.equal(c.audit().filter(({ action }) => action === 'team.reconcile.failure').length, 1);
  c.present.set(player, { user: { id: player }, roles: [], joined_at: serverJoin });
  await c.reconcile.scan();
  assert.deepEqual(c.bindings(), [leader, player]);
  c.present.delete(player);
  c.present.get(leader).joined_at = new Date(time).toISOString();
  await c.reconcile.scan();
  assert.ok(c.team().leadership_review_at);
  assert.deepEqual(c.bindings(), [leader]);
  const routes = new Set(c.rest.get.mock.calls.map(({ arguments: [route] }) => route));
  assert.deepEqual(routes, new Set([Routes.guildMember(guildId, leader), Routes.guildMember(guildId, player)]));
});

test('reconciliação conserva reserva de ingresso quando a saída ocorre durante a escrita do cargo', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db, { members: [] });
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  c.writer.put.mock.mockImplementation(async () => { started.resolve(); await release.promise; });
  const joining = c.participation.join(guildId, visitor, teamId);
  await started.promise;
  try {
    c.reconcile.memberRemoved(guildId, visitor);
    assert.equal(c.participation.pending(visitor), true);
    c.reconcile.drain();
  } finally { release.resolve(); }
  assert.equal((await joining).reason, 'participation_review');
  c.reconcile.drain();
  assert.deepEqual(c.bindings(), [leader]);
  assert.equal(db.prepare('SELECT state FROM team_participation_operations').get().state, 'needs_review');
  assert.ok(c.audit().some(({ reason }) => reason === 'pending_operation'));
});

test('saída concorrente do sucessor impede finalização da remoção administrativa do líder', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  c.writer.delete.mock.mockImplementation(async () => { started.resolve(); await release.promise; });
  const operation = c.interventions.execute(request, c.interventions.preview(request), { interactionId: id(60), channelId: logChannel });
  await started.promise;
  try {
    c.reconcile.memberRemoved(guildId, player);
    c.reconcile.memberRemoved(guildId, leader);
    assert.ok(c.team().leadership_review_at);
  } finally { release.resolve(); }
  assert.equal((await operation).reason, 'participation_review');
  assert.equal(c.team().leader_id, leader);
  assert.deepEqual(c.bindings(), [leader, player]);
});

test('saídas durante renomeação ou exclusão ficam persistidas e respeitam a reserva após reinício', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gadget-reconcile-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const filename = join(dir, 'test.sqlite');
  {
    using db = openDatabase(filename);
    const c = setup(t, db);
    db.exec("UPDATE teams SET state = 'needs_review'");
    c.reconcile.memberRemoved(guildId, player);
    c.reconcile.memberRemoved(guildId, leader);
    c.reconcile.drain();
    assert.deepEqual(c.bindings(), [leader, player]);
    assert.equal(c.team().leadership_review_at, null);
  }
  using db = openDatabase(filename);
  const c = setup(t, db, { prepare: false });
  c.reconcile.drain();
  assert.deepEqual(c.bindings(), [leader, player]);
  db.exec("UPDATE teams SET state = 'active', name = 'Pixel Foundry'");
  c.reconcile.drain();
  assert.deepEqual(c.bindings(), [leader]);
  assert.ok(c.team().leadership_review_at);
  assert.equal(c.team().name, 'Pixel Foundry');
  c.flags.private = false;
  c.flags.teamPrivate = false;
  await c.reconcile.publish();
  assert.equal(c.rest.post.mock.callCount(), 0);
  assert.ok(c.audit().every(({ publication_pending }) => publication_pending === 0));
});

test('remoção por ID exige identificação exclusiva, motivo, autorização e confirmação privada', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  c.present.delete(player);
  const send = (interaction) => handleInteraction(interaction, guildId, commands, c.recordAudit, c);
  function slash(sequence, actor, mentioned, typed, motive = 'Abandonou o servidor') {
    return {
      id: id(sequence), guildId, channelId: logChannel, user: { id: actor }, commandName: 'admin',
      isChatInputCommand: () => true, reply: t.mock.fn(), deferReply: t.mock.fn(), editReply: t.mock.fn(),
      options: {
        getSubcommandGroup: () => 'equipe', getSubcommand: () => 'remover',
        getUser: (option) => option === 'membro' && mentioned ? { id: mentioned } : null,
        getString: (option) => ({ equipe: teamId, 'membro-id': typed, motivo: motive })[option] ?? null,
      },
    };
  }

  const unauthorized = slash(70, visitor, null, player);
  await send(unauthorized);
  assert.equal(unauthorized.reply.mock.callCount(), 1);
  assert.equal(unauthorized.deferReply.mock.callCount(), 0);
  for (const command of [
    slash(71, admin, player, player), slash(72, admin, null, null), slash(73, admin, null, '123'),
    slash(74, admin, null, player, '   '),
  ]) {
    await send(command);
    assert.match(JSON.stringify(command.editReply.mock.calls[0].arguments[0]), /exatamente uma identificação/);
  }

  const cmd = slash(75, admin, null, player);
  await send(cmd);
  assert.equal(cmd.deferReply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
  assert.deepEqual(c.bindings(), [leader, player]);
  const customId = cmd.editReply.mock.calls[0].arguments[0].components[0].toJSON().components.at(-1).components[0].custom_id;
  await send({
    id: id(76), guildId, channelId: logChannel, user: { id: admin }, customId, isButton: () => true,
    client: { user: { id: bot } }, message: { channelId: logChannel, author: { id: bot }, flags: { has: () => true } },
    deferUpdate: t.mock.fn(), editReply: t.mock.fn(),
  });
  assert.deepEqual(c.bindings(), [leader]);
  assert.equal(c.audit().filter(({ action }) => action === 'team.admin.leave').length, 1);
  assert.equal(c.writer.delete.mock.callCount(), 0);
});

test('remoção administrativa por ID mantém vínculo se membro presente estiver sem cargo ou se a API falhar', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  const removal = { ...request, user: player, successor: undefined };
  const confirmation = c.interventions.preview(removal);
  const source = { interactionId: id(80), channelId: logChannel };
  c.present.get(player).roles = [];
  assert.equal((await c.interventions.execute(removal, confirmation, source)).reason, 'admin_role_mismatch');
  c.present.set(player, () => { throw discordError(50013, 403); });
  await assert.rejects(c.interventions.execute(removal, confirmation, source), DiscordAPIError);
  assert.deepEqual(c.bindings(), [leader, player]);
  assert.equal(c.writer.delete.mock.callCount(), 0);
  c.reconcile.memberRemoved(guildId, player);
  assert.equal((await c.interventions.execute(removal, confirmation, source)).reason, 'not_member');
});

test('resposta atrasada de ausência não remove vínculo criado após a consulta começar', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  const requested = Promise.withResolvers(), reply = Promise.withResolvers();
  c.present.set(player, async () => {
    requested.resolve();
    await reply.promise;
    throw discordError(10007, 404);
  });
  const scan = c.reconcile.scan();
  await requested.promise;
  db.prepare('UPDATE team_members SET joined_at = ? WHERE user_id = ?').run(new Date(time).toISOString(), player);
  reply.resolve();
  await scan;
  assert.deepEqual(c.bindings(), [leader, player]);
  assert.equal(c.cooldown(player), undefined);
});

test('a revisão não interfere em uma exclusão administrativa já reservada', (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  const store = createDeletionStore(db, guildId);
  const command = { mode: 'admin', actor: admin, target: teamId, motive: 'Exclusão confirmada' };
  const timestamp = new Date(time).toISOString();
  const reserved = store.reserve(command, store.snapshot(command), timestamp);
  c.reconcile.memberRemoved(guildId, leader);
  c.reconcile.drain();
  assert.equal(c.team().leadership_review_at, null);
  assert.deepEqual(c.bindings(), [leader, player]);
  for (const { kind } of reserved.resources) store.mark(teamId, kind, timestamp);
  store.finalize(teamId, {});
  c.reconcile.drain();
  assert.equal(c.team(), undefined);
  assert.deepEqual(c.bindings(), []);
  assert.equal(c.reconcile.hasDeferred(), false);
});
