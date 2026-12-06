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
import { createTeamCooldowns } from '../src/modules/teams/cooldowns.js';
import { createTeamInvites } from '../src/modules/teams/invites.js';
import { createTeamParticipation } from '../src/modules/teams/participation.js';
import { createAuditService } from '../src/services/audit.js';

const id = (n) => String(123456789012345600n + BigInt(n));
const guild = id(1), admin = id(2), leader = id(3), player = id(4), successor = id(5);
const bot = id(6), role = id(7), botRole = id(8), channel = id(9);
const teamId = '26eb5285-9e77-49fb-bbb8-5db80eb38133';
const start = Date.parse('2026-12-05T23:00:00.000Z');
const request = { guild, actor: admin, user: player, teamId, kind: 'join', motive: 'Solicitação aprovada' };
const source = { interactionId: id(90), channelId: channel };

function seed(db, team, name, owner, teamRole, members) {
  const now = new Date(start).toISOString();
  db.exec('BEGIN');
  db.prepare(`INSERT INTO teams (id,guild_id,name,normalized_name,leader_id,recruitment,state,creation_stage,role_id,category_id,created_at,updated_at)
    VALUES (?,?,?,?,?,'closed','active','finalize',?,?,?,?)`).run(team, guild, name, name.toLowerCase(), owner, teamRole,
    String(BigInt(teamRole) + 1000n), now, now);
  for (const member of [owner, ...members]) db.prepare('INSERT INTO team_members VALUES (?,?,?,?)').run(team, guild, member, now);
  db.exec('COMMIT');
}

function setup(t, db, members = []) {
  seed(db, teamId, 'Pixel Forge', leader, role, members);
  let now = start;
  const admins = [admin];
  const access = new Set([leader, ...members]);
  const faults = { change: async () => {} };
  const roles = [{ id: role, position: 1, permissions: '0', managed: false, mentionable: false },
    { id: botRole, position: 2, permissions: String(PermissionFlagsBits.ManageRoles) }];
  const rest = {
    async get(route) {
      assert.equal(db.isTransaction, false);
      if (route === Routes.guildRoles(guild)) return roles;
      const user = route.split('/').at(-1);
      return { user: { id: user, bot: user === bot }, roles: user === bot ? [botRole] : access.has(user) ? [role] : [] };
    },
  };
  const writer = {
    get: async (route) => roles.find(({ id }) => route === Routes.guildRole(guild, id)),
    put: t.mock.fn(async (route) => {
      assert.equal(db.isTransaction, false);
      await faults.change('join', route);
      access.add(route.split('/').at(-3));
    }),
    delete: t.mock.fn(async (route) => {
      assert.equal(db.isTransaction, false);
      await faults.change('leave', route);
      access.delete(route.split('/').at(-3));
    }),
  };
  const clock = () => now;
  const participation = createTeamParticipation(db, { guildId: guild, writer, clock });
  const interventions = createAdminInterventions(db, { participation, guildId: guild, adminUserIds: admins, rest, botUserId: () => bot, clock });
  const auditRest = { get: async () => ({ id: channel, guild_id: guild, type: ChannelType.GuildText, permission_overwrites: [{ id: guild, type: 0, deny: '1024', allow: '0' }] }), post: t.mock.fn() };
  for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, () => {});
  const recordAudit = createAuditService(db, { rest: auditRest, guildId: guild, logChannelId: channel, commands, adminUserIds: admins });
  const teamInterventions = createAdminInterventionHandler({ interventions, recordAudit, now: clock });
  const teamInvites = createTeamInvites(db, { guildId: guild, rest });
  return { access, roles, faults, writer, participation, interventions, auditRest, recordAudit, teamInterventions,
    teamInvites, adminUserIds: admins, advance: (ms) => { now += ms; }, cooldowns: createTeamCooldowns(db) };
}

function perform(context, action = request) {
  return context.interventions.execute(action, context.interventions.preview(action), source);
}

test('administração adiciona acima da capacidade em equipe fechada durante cooldown e cancela convites', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db, [10, 11, 12, 13, 14].map(id));
  const cooldown = c.cooldowns.apply(guild, player, 'voluntary_leave', start);
  const now = new Date(start).toISOString(), expiry = new Date(start + 172_800_000).toISOString();
  db.prepare("INSERT INTO team_invites VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, NULL)")
    .run(randomUUID(), guild, teamId, leader, player, now, expiry);
  const operation = await perform(c);
  assert.equal(operation.result, 'success');
  assert.equal(operation.occupied, 7);
  assert.equal(operation.team.capacity, 6);
  assert.deepEqual({ ...c.cooldowns.active(guild, player, start) }, cooldown);
  assert.equal(db.prepare('SELECT state FROM team_invites').get().state, 'CANCELLED');
  assert.equal(c.writer.put.mock.calls[0].arguments[0], Routes.guildMemberRole(guild, player, role));
  db.prepare("UPDATE teams SET recruitment = 'open'").run();
  assert.equal((await c.participation.join(guild, id(30), teamId)).reason, 'team_full');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('bloqueia vínculos existentes, cargos inseguros e hierarquia sem permissões', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  seed(db, randomUUID(), 'Outra Equipe', id(50), id(51), [player]);
  assert.equal(c.interventions.preview(request).currentTeam.name, 'Outra Equipe');
  const remove = { ...request, user: leader, kind: 'leave' };
  assert.equal(c.interventions.preview(remove).reason, 'admin_last_leader');
  const available = { ...request, user: id(60) };
  c.roles[0].permissions = String(PermissionFlagsBits.Administrator);
  assert.equal((await perform(c, available)).reason, 'admin_permissions');
  c.roles[0].permissions = '0';
  c.roles[1].position = 0;
  assert.equal((await perform(c, available)).reason, 'admin_permissions');
  assert.equal(c.writer.put.mock.callCount(), 0);
});

test('remoção administrativa aplica cooldown e sucessão atômica com invalidação dos convites', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db, [successor, player]);
  const remove = { ...request, kind: 'leave' };
  assert.equal((await perform(c, remove)).result, 'success');
  assert.equal(c.cooldowns.active(guild, player, start).reason, 'admin_removed');
  assert.equal(c.access.has(player), false);
  const leaderRemoval = { ...remove, user: leader };
  assert.equal(c.interventions.preview(leaderRemoval).reason, 'admin_successor');
  assert.equal(c.interventions.preview({ ...leaderRemoval, successor: leader }).reason, 'admin_successor');
  assert.equal(c.interventions.preview({ ...leaderRemoval, successor: player }).reason, 'admin_successor');
  const invite = await c.teamInvites.issue(leader, id(52));
  const outcome = await perform(c, { ...leaderRemoval, successor });
  assert.equal(outcome.result, 'success');
  assert.equal(outcome.successor, successor);
  assert.equal(db.prepare('SELECT leader_id FROM teams').get().leader_id, successor);
  assert.equal(c.teamInvites.isLeader(leader), false);
  assert.equal(c.teamInvites.isLeader(successor), true);
  assert.equal(db.prepare('SELECT state FROM team_invites WHERE id = ?').get(invite.id).state, 'CANCELLED');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_members').get().n, 1);
  assert.equal(c.access.has(leader), false);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('reset usa o cooldown original e deixa vínculos e outros usuários intactos', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db, [player]);
  const reset = { ...request, kind: 'reset' };
  assert.equal(c.interventions.preview(reset).reason, 'admin_no_cooldown');
  c.cooldowns.apply(guild, player, 'voluntary_leave', start);
  c.cooldowns.apply(guild, successor, 'expelled', start);
  const old = c.interventions.preview(reset);
  c.cooldowns.apply(guild, player, 'expelled', start + 1);
  assert.equal((await c.interventions.execute(reset, old, source)).reason, 'stale_confirmation');
  assert.equal((await perform(c, reset)).result, 'success');
  assert.equal(c.cooldowns.active(guild, player, start), undefined);
  assert.ok(c.cooldowns.active(guild, successor, start));
  assert.equal(c.access.has(player), true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_members').get().n, 2);
});

test('reserva de sucessão bloqueia participação concorrente e permite reconciliar resposta perdida', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db, [successor]);
  const removing = { ...request, user: leader, kind: 'leave', successor };
  const entered = Promise.withResolvers(), finish = Promise.withResolvers();
  c.faults.change = async () => {
    entered.resolve();
    await finish.promise;
    c.access.delete(leader);
    throw new Error('resposta perdida');
  };
  const pending = perform(c, removing);
  try {
    await entered.promise;
    assert.equal(c.interventions.preview(request).reason, 'participation_pending');
    assert.equal(c.interventions.preview({ ...removing, user: successor, successor: undefined }).reason, 'participation_pending');
    assert.equal(db.prepare('SELECT leader_id FROM teams').get().leader_id, leader);
  } finally { finish.resolve(); }
  const failed = await pending;
  assert.equal(failed.reason, 'participation_review');
  const reservation = c.participation.adminReservation(failed.operationId);
  assert.equal(reservation.successor_id, successor);
  assert.equal(reservation.admin_motive, request.motive);
  assert.equal(db.prepare('SELECT leader_id FROM teams').get().leader_id, leader);
  assert.equal((await c.interventions.recover(failed.operationId)).result, 'success');
  assert.equal(c.writer.delete.mock.callCount(), 1);
  assert.equal(c.cooldowns.active(guild, leader, start).reason, 'admin_removed');
  assert.equal(db.prepare('SELECT leader_id FROM teams').get().leader_id, successor);
});

test('recusa definitiva da API libera reserva, sem aplicar vínculo', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  c.faults.change = async () => { throw new DiscordAPIError({ message: 'simulado' }, 50013, 403, 'PUT', '/simulado', {}); };
  assert.equal((await perform(c)).reason, 'role_change_failed');
  assert.equal(c.participation.pending(player), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_members').get().n, 1);
});

function slash(t, sequence, subcommand = 'adicionar', actor = admin) {
  return { id: id(sequence), guildId: guild, channelId: channel, user: { id: actor }, commandName: 'admin',
    memberPermissions: { has: () => true }, isChatInputCommand: () => true,
    options: { getSubcommandGroup: () => subcommand === 'resetar-cooldown' ? 'membro' : 'equipe',
      getSubcommand: () => subcommand, getUser: (key) => key === 'membro' ? { id: player } : null,
      getString: (key) => ({ equipe: teamId, motivo: '@everyone <@123> motivo' })[key] ?? null },
    reply: t.mock.fn(), deferReply: t.mock.fn(), editReply: t.mock.fn() };
}

function click(t, sequence, customId, actor = admin) {
  return { id: id(sequence), guildId: guild, channelId: channel, user: { id: actor }, customId, isButton: () => true,
    client: { user: { id: bot } }, message: { channelId: channel, author: { id: bot }, flags: { has: () => true } },
    deferUpdate: t.mock.fn(), reply: t.mock.fn(), editReply: t.mock.fn() };
}

test('roteamento, /help, autocomplete e confirmações aplicam a lista explícita, expiração e uso único', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  const send = (interaction) => handleInteraction(interaction, guild, commands, c.recordAudit, c);
  for (const actor of [admin, player]) {
    const help = { ...slash(t, 70, 'adicionar', actor), commandName: 'help', options: undefined };
    await send(help);
    for (const command of ['admin equipe adicionar', 'admin equipe remover', 'admin membro resetar-cooldown']) {
      assert.equal(JSON.stringify(help.reply.mock.calls[0].arguments[0]).includes(command), actor === admin);
    }
    const lookup = slash(t, 71, 'adicionar', actor);
    lookup.isAutocomplete = () => true;
    lookup.options.getFocused = () => ({ name: 'equipe', value: 'Forge' });
    lookup.respond = t.mock.fn();
    await send(lookup);
    assert.deepEqual(lookup.respond.mock.calls[0].arguments[0], actor === admin
      ? [{ value: teamId, name: 'Pixel Forge' }] : []);
  }
  await send(slash(t, 72, 'adicionar', player));
  async function open(seq, step) {
    const command = slash(t, seq, step);
    await send(command);
    assert.equal(command.deferReply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
    const message = command.editReply.mock.calls[0].arguments[0];
    assert.deepEqual(message.allowedMentions, { parse: [] });
    return message.components[0].toJSON().components;
  }
  c.cooldowns.apply(guild, player, 'voluntary_leave', start);
  assert.match(JSON.stringify(await open(73, 'resetar-cooldown')), /Término original.*BRT/);
  const getButtons = async (seq) => (await open(seq)).at(-1).components.map(({ custom_id }) => custom_id);
  const [cancelled, cancel] = await getButtons(74);
  await send(click(t, 75, cancel));
  await send(click(t, 76, cancelled));
  const [expired] = await getButtons(77);
  c.advance(300_000);
  await send(click(t, 78, expired));
  const [confirmed] = await getButtons(79);
  await send(click(t, 80, confirmed, player));
  c.adminUserIds.pop();
  await send(click(t, 81, confirmed));
  assert.equal(c.writer.put.mock.callCount(), 0);
  c.adminUserIds.push(admin);
  await send(click(t, 82, confirmed));
  await send(click(t, 83, confirmed));
  assert.equal(c.writer.put.mock.callCount(), 1);
  const events = db.prepare("SELECT action FROM audit_logs WHERE action LIKE 'team.admin.%'").all().map(({ action }) => action);
  assert.ok(events.includes('team.admin.denied') && events.includes('team.admin.cancelled') && events.includes('team.admin.join'));
  const logs = c.auditRest.post.mock.calls.map(({ arguments: [, { body }] }) => body);
  const success = logs.find((body) => JSON.stringify(body.components).includes('Integrante adicionado administrativamente'));
  assert.deepEqual(success.allowed_mentions, { parse: [], users: [], roles: [], replied_user: false });
  assert.match(JSON.stringify(success.components), /＠everyone/);
});

test('auditoria registra remoção, sucessão e reset sem menções de notificação', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db, [player]);
  const send = (interaction) => handleInteraction(interaction, guild, commands, c.recordAudit, c);
  const removal = slash(t, 90, 'remover');
  removal.options.getUser = (key) => ({ id: key === 'membro' ? leader : player });
  await send(removal);
  const removalConfirm = removal.editReply.mock.calls[0].arguments[0].components[0].toJSON().components.at(-1).components[0].custom_id;
  await send(click(t, 91, removalConfirm));
  const reset = slash(t, 92, 'resetar-cooldown');
  reset.options.getUser = () => ({ id: leader });
  await send(reset);
  const resetConfirm = reset.editReply.mock.calls[0].arguments[0].components[0].toJSON().components.at(-1).components[0].custom_id;
  await send(click(t, 93, resetConfirm));
  assert.deepEqual(db.prepare('SELECT action FROM audit_logs ORDER BY rowid').all().map(({ action }) => action),
    ['team.admin.leave', 'team.admin.leadership', 'team.admin.reset']);
  const logs = c.auditRest.post.mock.calls.map(({ arguments: [, { body }] }) => body);
  assert.match(JSON.stringify(logs[0].components), /Integrante removido administrativamente.*24 horas.*BRT/);
  assert.match(JSON.stringify(logs[1].components), /Liderança alterada administrativamente/);
  assert.match(JSON.stringify(logs[2].components), /Cooldown resetado.*Término original.*BRT/);
  assert.ok(logs.every((body) => body.allowed_mentions.users.length === 0));
  assert.equal(c.cooldowns.active(guild, leader, start), undefined);
});

test('uma adição administrativa em outra conexão preserva a última vaga já reservada', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gadget-intervention-race-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, 'teams.sqlite');
  using db = openDatabase(path);
  using other = openDatabase(path);
  const context = setup(t, db);
  db.exec("UPDATE teams SET recruitment = 'open', capacity = 2");
  const inProgress = Promise.withResolvers(), finish = Promise.withResolvers();
  context.faults.change = async () => { inProgress.resolve(); await finish.promise; };
  const ordinary = context.participation.join(guild, id(66), teamId);
  await inProgress.promise;
  try {
    const concurrent = createTeamParticipation(other, { guildId: guild, writer: context.writer });
    const result = await concurrent.adminChange('join', guild, player, teamId, undefined, {
      ...source, actor: admin, motive: request.motive, roleId: role, version: 0, name: 'Pixel Forge',
    });
    assert.equal(result.reason, 'reserved_team_seat');
    assert.equal(context.writer.put.mock.callCount(), 1);
  } finally { finish.resolve(); }
  assert.equal((await ordinary).result, 'success');
  assert.equal((await perform(context)).occupied, 3);
  assert.deepEqual(other.prepare('PRAGMA foreign_key_check').all(), []);
});

test('remoção administrativa, reset e ingresso voluntário preservam a associação única', async (t) => {
  using db = openDatabase(':memory:');
  const c = setup(t, db);
  assert.equal((await perform(c)).result, 'success');
  assert.equal((await perform(c, { ...request, kind: 'leave' })).result, 'success');
  db.exec("UPDATE teams SET recruitment = 'open'");
  assert.equal((await c.participation.join(guild, player, teamId)).reason, 'active_cooldown');
  assert.equal((await perform(c, { ...request, kind: 'reset' })).result, 'success');
  assert.equal((await c.participation.join(guild, player, teamId)).result, 'success');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_members WHERE user_id = ?').get(player).n, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
