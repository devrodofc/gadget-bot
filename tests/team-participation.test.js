import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChannelType, DiscordAPIError, MessageFlags, Routes } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { openDatabase } from '../src/database/connection.js';
import { handleInteraction } from '../src/interactions/handle-interaction.js';
import { createParticipationHandler } from '../src/interactions/team-participation.js';
import { createTeamParticipation, participationPrefix } from '../src/modules/teams/participation.js';
import { createTeamQueries } from '../src/modules/teams/queries.js';
import { teamCreationStore } from '../src/modules/teams/creation-store.js';
import { createAuditService } from '../src/services/audit.js';
import { myTeamMessage, teamDirectoryMessage } from '../src/templates/team-queries.js';

const id = (number) => String(123456789012345600n + BigInt(number));
const guild = id(1);
const member = id(2);
const leader = id(3);
const bot = id(4);
const origin = id(5);
const teamId = '26eb5285-9e77-49fb-bbb8-5db80eb38133';
const otherTeam = '6380c23e-c8e2-4904-b88b-63fd6bf561ba';
const role = id(10);
const category = id(20);
const channelId = id(21);
const joined = '2026-12-05T19:00:00.000Z';
const now = Date.parse('2026-12-05T22:30:00.000Z');
const expires = '2026-12-06T22:30:00.000Z';

function seed(db, { capacity = 6, recruitment = 'open', withMember = false, second = false } = {}) {
  db.exec('BEGIN');
  const insertTeam = db.prepare(`INSERT INTO teams (id,guild_id,name,normalized_name,leader_id,recruitment,capacity,state,
    creation_stage,role_id,category_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'active','finalize',?,?,?,?)`);
  const add = db.prepare('INSERT INTO team_members VALUES (?,?,?,?)');
  insertTeam.run(teamId, guild, 'Pixel Forge', 'pixel forge', leader, recruitment, capacity, role, category, joined, joined);
  add.run(teamId, guild, leader, joined);
  if (withMember) add.run(teamId, guild, member, joined);
  if (second) {
    insertTeam.run(otherTeam, guild, 'Outra equipe', 'outra equipe', id(25), 'open', 6, id(11), id(30), joined, joined);
    add.run(otherTeam, guild, id(25), joined);
  }
  db.prepare("INSERT INTO team_channels VALUES (?, ?, 'general')").run(teamId, channelId);
  db.exec('COMMIT');
}

function setup(t, db, clock = () => now) {
  const writer = {
    get: async (route) => ({ id: route.split('/').at(-1), permissions: '0', managed: false, mentionable: false }),
    put: t.mock.fn(async () => assert.equal(db.isTransaction, false)),
    delete: t.mock.fn(async () => assert.equal(db.isTransaction, false)),
  };
  return { writer, service: createTeamParticipation(db, { writer, guildId: guild, clock }) };
}

function storedMember(db) {
  return db.prepare('SELECT * FROM team_members WHERE guild_id = ? AND user_id = ?').get(guild, member);
}

function storedOperation(db) {
  return db.prepare('SELECT * FROM team_participation_operations WHERE guild_id = ? AND user_id = ?').get(guild, member);
}

function discordError() {
  return new DiscordAPIError({ message: 'Recusado' }, 50013, 403, 'PUT', '/simulado', {});
}

test('entra em equipe aberta, atribui apenas o cargo existente e atualiza a ocupação', async (t) => {
  using db = openDatabase(':memory:');
  seed(db);
  const { service, writer } = setup(t, db);
  const result = await service.join(guild, member, teamId);
  assert.equal(result.result, 'success');
  assert.equal(result.occupied, 2);
  assert.equal(storedMember(db).team_id, teamId);
  assert.equal(storedOperation(db), undefined);
  assert.equal(writer.put.mock.calls[0].arguments[0], Routes.guildMemberRole(guild, member, role));
  assert.match(writer.put.mock.calls[0].arguments[1].reason, /^GADGET participação /);
  assert.equal(writer.delete.mock.callCount(), 0);
});

test('revalida servidor, recrutamento, limite e vínculo antes de alterar cargos', async (t) => {
  using db = openDatabase(':memory:');
  seed(db, { capacity: 1, recruitment: 'closed', second: true });
  const { service, writer } = setup(t, db);
  assert.equal((await service.join(id(90), member, teamId)).reason, 'invalid_participant');
  assert.equal((await service.join(guild, member, teamId)).reason, 'recruitment_closed');
  db.prepare("UPDATE teams SET recruitment = 'open' WHERE id = ?").run(teamId);
  assert.equal((await service.join(guild, member, teamId)).reason, 'team_full');
  assert.equal((await service.join(guild, leader, otherTeam)).reason, 'already_member');
  db.prepare("UPDATE teams SET state = 'needs_review' WHERE id = ?").run(otherTeam);
  assert.equal((await service.join(guild, member, otherTeam)).reason, 'team_unavailable');
  assert.equal(writer.put.mock.callCount(), 0);
});

test('duas conexões SQLite disputam a última vaga sem exceder a capacidade ou permitir criação concorrente', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gadget-participation-race-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const path = join(directory, 'team.sqlite');
  using db = openDatabase(path);
  using second = openDatabase(path);
  seed(db, { capacity: 2, second: true });
  const first = setup(t, db);
  const rival = setup(t, second);
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  first.writer.put.mock.mockImplementation(() => {
    assert.equal(db.isTransaction, false);
    entered.resolve();
    return finish.promise;
  });

  const original = first.service.join(guild, member, teamId);
  await entered.promise;
  try {
    assert.equal((await rival.service.join(guild, id(70), teamId)).reason, 'team_full');
    assert.equal((await rival.service.join(guild, member, otherTeam)).reason, 'participation_pending');
    const draft = { name: 'Nova equipe', normalizedName: 'nova equipe', description: null, recruitment: 'open', roleIds: [] };
    assert.equal(teamCreationStore(second).reserve(guild, member, draft).reason, 'participation_pending');
    assert.equal(storedMember(second), undefined);
    const directory = await createTeamQueries(second, { guildId: guild }).browse(0, id(70));
    const reserved = directory.teams.find(({ id: team }) => team === teamId);
    assert.equal(reserved.occupied, 1);
    assert.equal(reserved.reserved, 1);
    assert.equal(rival.writer.put.mock.callCount(), 0);
  } finally {
    finish.resolve();
    assert.equal((await original).occupied, 2);
  }
  assert.equal(storedOperation(second), undefined);
});

test('saída remove apenas o cargo da equipe e aplica 24 horas persistentes, com expiração no instante exato', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gadget-cooldown-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const path = join(directory, 'team.sqlite');
  {
    using db = openDatabase(path);
    seed(db, { withMember: true, second: true });
    const { service, writer } = setup(t, db);
    assert.equal((await service.leave(guild, leader, teamId, joined)).reason, 'leader_cannot_leave');
    assert.equal((await service.leave(guild, member, teamId, expires)).reason, 'stale_confirmation');
    assert.equal(writer.delete.mock.callCount(), 0);
    const result = await service.leave(guild, member, teamId, joined);
    assert.equal(result.occupied, 1);
    assert.deepEqual(result.cooldown, { started_at: new Date(now).toISOString(), expires_at: expires, reason: 'voluntary_leave' });
    assert.equal(writer.delete.mock.calls[0].arguments[0], Routes.guildMemberRole(guild, member, role));
    assert.equal(storedMember(db), undefined);
    assert.equal(db.prepare('SELECT role_id FROM teams WHERE id = ?').get(teamId).role_id, role);
    assert.equal(db.prepare('SELECT channel_id FROM team_channels').get().channel_id, channelId);
  }

  using db = openDatabase(path);
  let time = Date.parse(expires) - 1;
  const { service, writer } = setup(t, db, () => time);
  assert.equal((await service.join(guild, member, otherTeam)).reason, 'active_cooldown');
  assert.equal(writer.put.mock.callCount(), 0);
  time += 1;
  assert.equal((await service.join(guild, member, otherTeam)).result, 'success');
});

test('recusa definitiva libera a reserva, mas perda da resposta conserva a vaga e não repete a atribuição', async (t) => {
  using db = openDatabase(':memory:');
  seed(db, { capacity: 2 });
  const { service, writer } = setup(t, db);
  writer.put.mock.mockImplementation(async () => { throw discordError(); });
  assert.equal((await service.join(guild, member, teamId)).reason, 'role_change_failed');
  assert.equal(storedOperation(db), undefined);
  writer.put.mock.mockImplementation(async () => { throw new Error('Resposta perdida'); });
  assert.equal((await service.join(guild, member, teamId)).reason, 'participation_review');
  assert.equal(storedMember(db), undefined);
  const operation = storedOperation(db);
  assert.equal(operation.kind, 'join');
  assert.equal(operation.role_id, role);
  assert.equal(operation.state, 'needs_review');
  assert.equal((await service.join(guild, member, teamId)).reason, 'participation_pending');
  assert.equal((await service.join(guild, id(71), teamId)).reason, 'team_full');
  assert.equal(writer.put.mock.callCount(), 2);
});

test('falhas de saída preservam vínculo e cooldown e identificam a resposta confirmada para recuperação', async (t) => {
  using db = openDatabase(':memory:');
  seed(db, { withMember: true });
  const { service, writer } = setup(t, db);
  writer.delete.mock.mockImplementation(async () => { throw discordError(); });
  assert.equal((await service.leave(guild, member, teamId, joined)).reason, 'role_change_failed');
  assert.equal(storedOperation(db), undefined);
  assert.equal(storedMember(db).team_id, teamId);

  db.exec("CREATE TRIGGER test_cooldown_failure BEFORE INSERT ON team_cooldowns BEGIN SELECT RAISE(ABORT, 'teste'); END");
  writer.delete.mock.mockImplementation(async () => assert.equal(db.isTransaction, false));
  assert.equal((await service.leave(guild, member, teamId, joined)).reason, 'participation_review');
  assert.equal(storedMember(db).team_id, teamId);
  assert.equal(db.prepare('SELECT count(*) AS n FROM team_cooldowns').get().n, 0);
  assert.equal(storedOperation(db).discord_confirmed_at, new Date(now).toISOString());
  assert.equal(storedOperation(db).state, 'needs_review');
  assert.equal((await service.leave(guild, member, teamId, joined)).reason, 'participation_pending');
  assert.equal(writer.delete.mock.callCount(), 2);
});

test('resultado incerto na remoção do cargo mantém vínculo, evita cooldown prematuro e bloqueia repetição', async (t) => {
  using db = openDatabase(':memory:');
  seed(db, { withMember: true });
  const { service, writer } = setup(t, db);
  writer.delete.mock.mockImplementation(async () => { throw new Error('Conexão interrompida'); });
  assert.equal((await service.leave(guild, member, teamId, joined)).reason, 'participation_review');
  assert.equal(storedOperation(db).discord_confirmed_at, null);
  assert.equal(storedMember(db).team_id, teamId);
  assert.equal(db.prepare('SELECT count(*) AS n FROM team_cooldowns').get().n, 0);
  assert.equal((await service.leave(guild, member, teamId, joined)).reason, 'participation_pending');
  assert.equal(writer.delete.mock.callCount(), 1);
});

function components(payload) {
  return payload.components[0].toJSON().components;
}

function rendered(payload) {
  return components(payload).flatMap(({ content }) => content ?? []).join('\n');
}

function buttons(payload) {
  return components(payload).flatMap(({ components = [] }) => components);
}

test('a busca vincula botões a IDs internos e desabilita entradas proibidas, sem ocultar a equipe', async (t) => {
  using db = openDatabase(':memory:');
  seed(db, { second: true, withMember: true });
  const { service } = setup(t, db);
  const queries = createTeamQueries(db, { guildId: guild, rest: { get: async () => [] } });
  const mine = await queries.mine(member);
  assert.equal(buttons(myTeamMessage(mine, member))[0].style, 4);
  assert.match(rendered(myTeamMessage(await queries.mine(leader), leader)), /Líderes não podem sair/);
  assert.equal(buttons(myTeamMessage(await queries.mine(leader), leader)).length, 0);
  const browser = await queries.browse(0, id(90));
  const first = teamDirectoryMessage(browser, id(90));
  assert.deepEqual(buttons(first).map(({ disabled }) => disabled), [false, false]);
  assert.ok(buttons(first).some(({ custom_id }) => custom_id === `${participationPrefix}join:${id(90)}:${teamId}`));
  assert.ok(buttons(teamDirectoryMessage(await queries.browse(0, member), member)).every(({ disabled }) => disabled));
  await service.leave(guild, member, teamId, joined);
  // A consulta lê o relógio real, ao contrário do serviço com relógio injetado.
  db.prepare('UPDATE team_cooldowns SET expires_at = ?').run(new Date(Date.now() + 60_000).toISOString());
  const restricted = teamDirectoryMessage(await queries.browse(0, member), member);
  assert.ok(buttons(restricted).every(({ disabled }) => disabled));
  assert.match(rendered(restricted), /Término:.*\(BRT\)/);
  assert.match(rendered(restricted), /Tempo restante/);
});

function privateClick(t, serial, customId, userId = member) {
  return {
    id: id(serial), guildId: guild, channelId: origin, user: { id: userId }, client: { user: { id: bot } },
    message: { channelId: origin, author: { id: bot }, flags: { has: (flag) => flag === MessageFlags.Ephemeral } },
    isButton: () => true, customId, reply: t.mock.fn(), deferReply: t.mock.fn(), deferUpdate: t.mock.fn(), editReply: t.mock.fn(),
  };
}

test('confirmação privada é de uso único, aceita cancelar e bloqueia outros usuários', async (t) => {
  using db = openDatabase(':memory:');
  seed(db, { withMember: true });
  const { service, writer } = setup(t, db);
  const handleParticipation = createParticipationHandler({ participation: service });
  const leaveId = `${participationPrefix}leave:${member}:${teamId}`;
  async function prompt(serial) {
    const click = privateClick(t, serial, leaveId);
    await handleInteraction(click, guild, commands, undefined, { handleParticipation });
    assert.equal(click.deferReply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
    const payload = click.editReply.mock.calls[0].arguments[0];
    assert.match(rendered(payload), /24 horas/);
    return buttons(payload).map(({ custom_id }) => custom_id);
  }
  const [used, cancel] = await prompt(60);
  const cancelClick = privateClick(t, 61, cancel);
  await handleParticipation(cancelClick);
  assert.match(rendered(cancelClick.editReply.mock.calls[0].arguments[0]), /Saída cancelada/);
  const stale = privateClick(t, 62, used);
  await handleParticipation(stale);
  assert.match(rendered(stale.reply.mock.calls[0].arguments[0]), /expirou/);
  assert.equal(storedMember(db).team_id, teamId);

  const [confirm] = await prompt(63);
  const stranger = privateClick(t, 64, confirm, id(90));
  await handleParticipation(stranger);
  assert.equal(stranger.deferUpdate.mock.callCount(), 0);
  assert.equal(writer.delete.mock.callCount(), 0);
  const own = privateClick(t, 65, confirm);
  await handleParticipation(own);
  await handleParticipation(privateClick(t, 66, confirm));
  assert.match(rendered(own.editReply.mock.calls[0].arguments[0]), /Você saiu/);
  assert.equal(writer.delete.mock.callCount(), 1);
  assert.equal(storedMember(db), undefined);
});

test('audita ingresso, saída, cooldown e bloqueio, e confirma links apenas depois da atribuição', async (t) => {
  using db = openDatabase(':memory:');
  seed(db, { second: true });
  const { service } = setup(t, db);
  for (const level of ['info', 'warn']) t.mock.method(console, level, () => {});
  const logChannelId = id(99);
  const post = t.mock.fn();
  const recordAudit = createAuditService(db, { commands, guildId: guild, logChannelId, rest: {
    post, get: async () => ({ id: logChannelId, guild_id: guild, type: ChannelType.GuildText, permission_overwrites: [{ id: guild, type: 0, deny: '1024', allow: '0' }] }),
  } });
  const handle = createParticipationHandler({ participation: service, recordAudit, teamQueries: {
    availableChannels: async () => [{ channel_id: channelId, purpose: 'general' }],
  } });
  const enter = privateClick(t, 70, `${participationPrefix}join:${member}:${teamId}`);
  await handle(enter);
  const payload = enter.editReply.mock.calls[0].arguments[0];
  assert.match(rendered(payload), /Você entrou/);
  assert.ok(rendered(payload).includes(`<#${channelId}>`));
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  const auditPayload = post.mock.calls[0].arguments[1].body;
  const log = JSON.stringify(auditPayload);
  assert.match(log, /Integrante entrou na equipe/);
  assert.ok(log.includes(`<@${member}>`) && log.includes(`<#${origin}>`) && log.includes('2/6') && log.includes('(BRT)'));

  const prompt = privateClick(t, 71, `${participationPrefix}leave:${member}:${teamId}`);
  await handle(prompt);
  await handle(privateClick(t, 72, buttons(prompt.editReply.mock.calls[0].arguments[0])[0].custom_id));
  const blocked = privateClick(t, 73, `${participationPrefix}join:${member}:${otherTeam}`);
  await handle(blocked);
  assert.match(rendered(blocked.editReply.mock.calls[0].arguments[0]), /06\/12\/2026 às 19:30:00 \(BRT\)/);
  const records = db.prepare('SELECT action, result, reason FROM audit_logs ORDER BY rowid').all();
  assert.deepEqual(records.map(({ action, result, reason }) => [action, result, reason]), [
    ['team.join', 'success', null], ['team.leave', 'success', null], ['team.cooldown', 'success', null],
    ['team.join', 'denied', 'active_cooldown'],
  ]);
});

test('confirmação antiga expira após cinco minutos e não remove o cargo', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  using db = openDatabase(':memory:');
  seed(db, { withMember: true });
  const { service, writer } = setup(t, db);
  const handle = createParticipationHandler({ participation: service });
  const prompt = privateClick(t, 74, `${participationPrefix}leave:${member}:${teamId}`);
  await handle(prompt);
  const confirmation = buttons(prompt.editReply.mock.calls[0].arguments[0])[0].custom_id;
  t.mock.timers.tick(5 * 60 * 1_000);
  const expired = privateClick(t, 75, confirmation);
  await handle(expired);
  assert.match(rendered(expired.reply.mock.calls[0].arguments[0]), /expirou/);
  assert.equal(writer.delete.mock.callCount(), 0);
});

test('verificação do cargo bloqueia ingresso sem realizar PUT e libera a reserva para nova tentativa', async (t) => {
  using db = openDatabase(':memory:');
  seed(db);
  const { writer, service } = setup(t, db);
  for (const current of [
    { id: role, permissions: '8', managed: false, mentionable: false },
    { id: role, permissions: '0', managed: true, mentionable: false },
    { id: id(90), permissions: '0', managed: false, mentionable: false },
  ]) {
    writer.get = async (route, { signal }) => {
      assert.equal(route, Routes.guildRole(guild, role));
      assert.equal(db.isTransaction, false);
      assert.ok(signal);
      return current;
    };
    const result = await service.join(guild, member, teamId);
    assert.equal(result.reason, 'unsafe_team_role');
    assert.equal(storedMember(db), undefined);
    assert.equal(storedOperation(db), undefined);
  }
  writer.get = async () => { throw new Error('Timeout simulado'); };
  assert.equal((await service.join(guild, member, teamId)).reason, 'role_check_failed');
  assert.equal(writer.put.mock.callCount(), 0);
  assert.equal(storedOperation(db), undefined);
  writer.get = async () => ({ id: role, permissions: '0', managed: false, mentionable: false });
  assert.equal((await service.join(guild, member, teamId)).result, 'success');
});
