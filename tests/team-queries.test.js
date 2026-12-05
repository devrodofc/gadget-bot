import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType, MessageFlags, Routes } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { openDatabase } from '../src/database/connection.js';
import { handleInteraction } from '../src/interactions/handle-interaction.js';
import { createTeamQueries } from '../src/modules/teams/queries.js';
import { createAuditService } from '../src/services/audit.js';
import { myTeamMessage, teamDirectoryMessage } from '../src/templates/team-queries.js';

const id = (number) => String(123456789012345600n + BigInt(number));
const guildId = id(1);
const owner = id(2);
const botId = id(3);
const origin = id(4);
const liveRole = id(5);
const goneRole = id(6);
const voice = id(7);
const goneChannel = id(8);
const now = '2026-12-05T20:00:00.000Z';

function team(db, n, { state = 'active', recruitment = 'open', capacity = 6, server = guildId } = {}) {
  const leader = n === 0 ? owner : id(100 + n);
  db.exec('BEGIN');
  db.prepare(`INSERT INTO teams (id,guild_id,name,normalized_name,description,leader_id,recruitment,capacity,state,
    creation_stage,role_id,category_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(`team-${n}`, server, n === 0 ? '**Pixel**' : `Equipe ${n}`, `equipe-${n}`,
      n === 0 ? 'Teste <@123> @everyone' : null, leader, recruitment, capacity, state, 'finalize', id(200 + n), id(300 + n), now, now);
  db.prepare('INSERT INTO team_members VALUES (?,?,?,?)').run(`team-${n}`, server, leader, now);
  db.exec('COMMIT');
}

function contents(payload) {
  return payload.components[0].toJSON().components.flatMap(({ content }) => content ?? []).join('\n');
}

function lists(db) {
  return createTeamQueries(db, { guildId, rest: { get: async (route) => {
    if (route === Routes.guildRoles(guildId)) return [{ id: liveRole }];
    if (route === Routes.guildChannels(guildId)) return [{ id: voice, parent_id: id(300), guild_id: guildId }];
    throw new Error('rota inesperada');
  } } });
}

test('Minha equipe distingue ausência e criação pendente de uma equipe ativa', async () => {
  using db = openDatabase(':memory:');
  const queries = lists(db);
  assert.match(contents(myTeamMessage(await queries.mine(owner))), /ainda não faz parte/);
  team(db, 0, { state: 'needs_review' });
  assert.match(contents(myTeamMessage(await queries.mine(owner))), /aguardando revisão/);
  assert.equal((await queries.browse()).total, 0);
});

test('Minha equipe mostra liderança e ocupação, sanitiza texto e omite recursos excluídos', async () => {
  using db = openDatabase(':memory:');
  team(db, 0);
  db.prepare('INSERT INTO team_members VALUES (?,?,?,?)').run('team-0', guildId, id(20), now);
  for (const role of [liveRole, goneRole]) db.prepare('INSERT INTO team_recruitment_roles VALUES (?,?)').run('team-0', role);
  db.prepare('INSERT INTO team_channels VALUES (?,?,?)').run('team-0', voice, 'voice');
  db.prepare('INSERT INTO team_channels VALUES (?,?,?)').run('team-0', goneChannel, 'general');
  const queries = lists(db);
  const payload = myTeamMessage(await queries.mine(id(20)));
  const text = contents(payload);
  assert.ok(text.includes(`👑 <@${owner}>`) && text.includes(`👤 <@${id(20)}>`));
  assert.ok(text.includes(`<#${voice}>`) && text.includes(`<@&${liveRole}>`));
  assert.match(text, /2\/6/);
  assert.match(text, /🟢 Aberto/);
  assert.ok(!text.includes(goneChannel) && !text.includes(goneRole) && !text.includes('@everyone') && !text.includes('<@123>'));
  assert.ok(text.includes('\\*\\*Pixel\\*\\*'));
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  assert.ok(!contents(teamDirectoryMessage(await queries.browse(), owner)).includes(`<#${voice}>`));
});

test('busca pagina cinco equipes, inclui fechadas e lotadas e ignora criações incompletas ou de outro servidor', async () => {
  using db = openDatabase(':memory:');
  const queries = lists(db);
  assert.match(contents(teamDirectoryMessage(await queries.browse(), owner)), /Nenhuma equipe ativa/);
  for (let n = 0; n < 6; n++) team(db, n, n === 1 ? { capacity: 1, recruitment: 'closed' } : {});
  team(db, 7, { state: 'creating' });
  team(db, 8, { server: id(90) });
  const first = await queries.browse();
  const second = await queries.browse(1);
  assert.equal(first.teams.length, 5);
  assert.equal(second.teams.length, 1);
  assert.equal(first.total, 6);
  const payload = teamDirectoryMessage(first, owner);
  const text = contents(payload);
  assert.match(text, /🔴 Fechado/);
  assert.match(text, /1\/1 · 🟠 Lotada/);
  assert.match(text, /Página 1 de 2/);
  assert.equal(text.match(/Descrição:/g)?.length, 1);
  assert.ok(!text.includes('Procurando:'));
  const controls = payload.components[0].toJSON().components.at(-1).components;
  assert.deepEqual(controls.map(({ disabled }) => disabled), [true, false]);
  assert.equal(controls[1].custom_id, `teams:browse:page:${owner}:1`);
  assert.deepEqual(teamDirectoryMessage(second, owner).components[0].toJSON().components.at(-1).components
    .map(({ disabled }) => disabled), [false, true]);
});

test('respeita o limite total de texto mesmo com descrições e listas de cargos longas', () => {
  const entry = { name: '*'.repeat(50), description: '*'.repeat(500), memberIds: [], roleIds: Array.from({ length: 25 }, (_, n) => id(n + 10)), occupied: 6,
    capacity: 6, recruitment: 'closed' };
  const text = contents(teamDirectoryMessage({ teams: Array(5).fill(entry), page: 0, total: 10, pages: 2 }, owner));
  assert.ok(text.length <= 4000);
  assert.match(text, /\+10/);
});

test('paginação consulta novamente, recusa outro usuário ou mensagem pública e audita falha sem duplicar', async (t) => {
  using db = openDatabase(':memory:');
  for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, () => {});
  for (let n = 0; n < 6; n++) team(db, n);
  const teamQueries = lists(db);
  const audit = createAuditService(db, { guildId, commands });
  function interaction(n, overrides = {}) {
    return {
      id: id(n), guildId, channelId: origin, user: { id: owner }, client: { user: { id: botId } },
      message: { channelId: origin, author: { id: botId }, flags: { has: (flag) => flag === MessageFlags.Ephemeral } },
      customId: `teams:browse:page:${owner}:1`, isButton: () => true,
      reply: t.mock.fn(), deferUpdate: t.mock.fn(async function () { this.deferred = true; }),
      editReply: t.mock.fn(), followUp: t.mock.fn(), ...overrides,
    };
  }
  const denied = interaction(50, { user: { id: id(51) } });
  const foreign = interaction(55, { guildId: id(90) });
  await handleInteraction(foreign, guildId, commands, audit, { teamQueries });
  assert.equal(foreign.deferUpdate.mock.callCount(), 0);
  assert.equal(foreign.reply.mock.callCount(), 0);
  const publicMessage = interaction(52, { message: { channelId: origin, author: { id: botId }, flags: { has: () => false } } });
  for (const attempt of [denied, publicMessage]) {
    await handleInteraction(attempt, guildId, commands, audit, { teamQueries });
    assert.equal(attempt.deferUpdate.mock.callCount(), 0);
    assert.equal(attempt.reply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
  }
  await teamQueries.browse(0);
  db.prepare("UPDATE teams SET state = 'needs_review' WHERE id = ?").run('team-5');
  const allowed = interaction(53);
  await handleInteraction(allowed, guildId, commands, audit, { teamQueries });
  assert.match(contents(allowed.editReply.mock.calls[0].arguments[0]), /Página 1 de 1 • 5 equipes/);
  const failure = interaction(54);
  const failing = { browse: async () => { throw new Error('Detalhe privado'); } };
  await handleInteraction(failure, guildId, commands, audit, { teamQueries: failing });
  await handleInteraction(failure, guildId, commands, audit, { teamQueries: failing });
  assert.equal(failure.followUp.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
  const rows = db.prepare('SELECT result, reason, metadata FROM audit_logs ORDER BY rowid').all();
  assert.deepEqual(rows.map(({ result, reason }) => [result, reason]), [
    ['denied', 'invalid_pagination'], ['denied', 'invalid_pagination'], ['success', null], ['failure', 'execution_failed'],
  ]);
  assert.deepEqual(JSON.parse(rows[2].metadata), { buttonId: 'teams:browse', navigation: true });
});
