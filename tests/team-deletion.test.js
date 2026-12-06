import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ButtonStyle, ChannelType, DiscordAPIError, MessageFlags, PermissionFlagsBits, RESTJSONErrorCodes, Routes } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { openDatabase } from '../src/database/connection.js';
import { createDeletionHandler } from '../src/interactions/team-deletion.js';
import { handleInteraction } from '../src/interactions/handle-interaction.js';
import { overwrites } from '../src/modules/teams/creation.js';
import { teamCategoryName, teamChannels } from '../src/modules/teams/creation-rules.js';
import { createTeamDeletion } from '../src/modules/teams/deletion.js';
import { createTeamInvites } from '../src/modules/teams/invites.js';
import { createTeamManagement } from '../src/modules/teams/management.js';
import { createTeamParticipation } from '../src/modules/teams/participation.js';
import { createTeamQueries } from '../src/modules/teams/queries.js';
import { createAuditService } from '../src/services/audit.js';
import { mutationAudit } from '../src/services/mutation-audit.js';
import { myTeamMessage } from '../src/templates/team-queries.js';

const id = (n) => String(123456789012345600n + BigInt(n));
const guild = id(1), leader = id(2), member = id(3), bot = id(4), origin = id(5), admin = id(6);
const roleId = id(7), categoryId = id(8), botRoleId = id(9), externalId = id(10), visitor = id(11);
const teamId = '26eb5285-9e77-49fb-bbb8-5db80eb38133';
const instant = '2026-12-05T23:30:00.000Z';
const end = '2026-12-06T23:30:00.000Z';
const channelIds = teamChannels.map((_, index) => id(20 + index));
const roleRoute = Routes.guildRole(guild, roleId);
const deletionRoutes = [...channelIds, categoryId].map((entry) => Routes.channel(entry)).concat(roleRoute);
const adminRequest = { guild, actor: admin, mode: 'admin', target: teamId, motive: 'Equipe descontinuada' };
const leaderRequest = { guild, actor: leader, mode: 'leader', target: teamId };

function insertTeam(db, { key = teamId, role = roleId, category = categoryId, others = [] } = {}) {
  db.exec('BEGIN');
  db.prepare(`INSERT INTO teams (id,guild_id,name,normalized_name,leader_id,recruitment,state,creation_stage,role_id,category_id,created_at,updated_at)
    VALUES (?,?,'Pixel Forge','pixel forge',?,'open','active','finalize',?,?,?,?)`).run(key, guild, leader, role, category, instant, instant);
  for (const user of [leader, ...others]) db.prepare('INSERT INTO team_members VALUES (?,?,?,?)').run(key, guild, user, instant);
  db.exec('COMMIT');
}

function seed(db, others) {
  insertTeam(db, { others });
  const insert = db.prepare('INSERT INTO team_channels VALUES (?,?,?)');
  teamChannels.forEach(({ purpose }, index) => insert.run(teamId, channelIds[index], purpose));
}

function discordError(code, status = 404) {
  return new DiscordAPIError({ message: 'Falha simulada' }, code, status, 'DELETE', '/simulado', {});
}

function setup(t, db, options = {}) {
  const { others = [], seeded = false, state, config } = options;
  if (!seeded) seed(db, others);
  const layout = overwrites(guild, roleId, bot);
  const existing = state?.existing ?? new Map([
    [categoryId, { id: categoryId, guild_id: guild, type: ChannelType.GuildCategory, permission_overwrites: layout }],
    ...teamChannels.map(({ type }, index) => [channelIds[index], {
      id: channelIds[index], guild_id: guild, type, parent_id: categoryId, permission_overwrites: layout,
    }]),
    [externalId, { id: externalId, guild_id: guild, type: ChannelType.GuildText, permission_overwrites: [] }],
  ]);
  const roles = state?.roles ?? [
    { id: guild, position: 0, permissions: '0' },
    { id: botRoleId, position: 10, permissions: String(PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ManageRoles) },
    { id: roleId, position: 1, permissions: '0', managed: false, mentionable: false },
  ];
  const faults = { beforeDelete: async () => {}, beforeGet: async () => {}, gateway: [] };
  const writer = {
    get: async (route) => {
      assert.equal(db.isTransaction, false);
      await faults.beforeGet(route);
      if (route === Routes.guild(guild)) return { id: guild };
      if (route === Routes.guildMember(guild, bot)) return { user: { id: bot }, roles: [botRoleId] };
      if (route === Routes.guildRoles(guild)) return roles;
      if (route === Routes.guildChannels(guild)) return [...existing.values()];
      const entry = existing.get(route.split('/').at(-1));
      if (!entry) throw discordError(RESTJSONErrorCodes.UnknownChannel);
      return entry;
    },
    delete: t.mock.fn(async (route) => {
      assert.equal(db.isTransaction, false);
      await faults.beforeDelete(route);
      if (route === roleRoute) roles.splice(roles.findIndex(({ id: entry }) => entry === roleId), 1);
      else existing.delete(route.split('/').at(-1));
    }),
  };
  const gatewayChannels = () => [...existing.values()].map(({ id, parent_id }) => ({ id, parentId: parent_id })).concat(faults.gateway);
  const deletion = createTeamDeletion(db, { guildId: guild, botUserId: () => bot, writer, adminUserIds: [admin],
    gatewayChannels, clock: () => new Date(instant), ...config });
  return { deletion, writer, existing, roles, faults };
}

const count = (db, table) => db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get().total;
const routes = (writer) => writer.delete.mock.calls.map(({ arguments: [route] }) => route);
const execute = (deletion, request = leaderRequest) => deletion.execute(request, deletion.preview(request));

test('líder sozinho exclui exclusivamente os quatro canais, categoria e cargo em ordem', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer, existing } = setup(t, db);
  db.prepare('INSERT INTO team_cooldowns VALUES (?,?,?,?,?)').run(guild, leader, instant, end, 'voluntary_leave');
  const cooldown = db.prepare('SELECT * FROM team_cooldowns').get();
  const result = await execute(deletion);
  assert.equal(result.result, 'success');
  assert.equal(result.occupied, 1);
  assert.deepEqual(routes(writer), deletionRoutes);
  assert.deepEqual([...existing.keys()], [externalId]);
  for (const table of ['teams', 'team_members', 'team_channels', 'team_deletions', 'team_deletion_resources']) {
    assert.equal(count(db, table), 0);
  }
  assert.deepEqual(db.prepare('SELECT * FROM team_cooldowns').get(), cooldown);
  insertTeam(db, { key: randomUUID(), role: id(70), category: id(71) });
  assert.equal(count(db, 'teams'), 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('administrador autorizado pode excluir equipe com integrantes e invalida convites sem tocar em cooldowns', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion } = setup(t, db, { others: [member] });
  const inviteId = randomUUID();
  db.prepare("INSERT INTO team_invites VALUES (?,?,?,?,?,'PENDING',?,?,NULL)").run(inviteId, guild, teamId, leader, visitor, instant, end);
  for (const user of [leader, member]) db.prepare('INSERT INTO team_cooldowns VALUES (?,?,?,?,?)').run(guild, user, instant, end, 'voluntary_leave');
  const cooldowns = db.prepare('SELECT * FROM team_cooldowns ORDER BY user_id').all();
  const result = await execute(deletion, adminRequest);
  assert.equal(result.result, 'success');
  assert.equal(result.occupied, 2);
  assert.equal(count(db, 'team_invites'), 0);
  assert.equal(count(db, 'team_members'), 0);
  assert.deepEqual(db.prepare('SELECT * FROM team_cooldowns ORDER BY user_id').all(), cooldowns);
});

test('bloqueia líder acompanhado, membro comum, servidor incorreto e exclusão administrativa inválida', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer } = setup(t, db, { others: [member] });
  assert.equal(deletion.preview(leaderRequest).reason, 'deletion_members');
  assert.equal(deletion.preview({ ...leaderRequest, actor: member }).reason, 'deletion_denied');
  assert.equal(deletion.preview({ ...adminRequest, actor: member }).reason, 'deletion_denied');
  assert.equal(deletion.preview({ ...adminRequest, guild: id(55) }).reason, 'deletion_denied');
  assert.equal(deletion.preview({ ...adminRequest, motive: '   ' }).reason, 'invalid_motive');
  assert.equal(deletion.preview({ ...adminRequest, target: 'Pixel Forge' }).reason, 'deletion_missing');
  assert.deepEqual(deletion.autocomplete(guild, member, 'Pixel'), []);
  assert.deepEqual(deletion.autocomplete(guild, admin, "x' OR 1=1 --"), []);
  assert.deepEqual(deletion.autocomplete(guild, admin, ' PIXEL'), [{ name: 'Pixel Forge', value: teamId }]);
  assert.equal(writer.delete.mock.callCount(), 0);
});

test('revalida integrantes, liderança e reservas de participação antes de qualquer DELETE', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer } = setup(t, db);
  const preview = deletion.preview(leaderRequest);
  db.prepare('INSERT INTO team_members VALUES (?,?,?,?)').run(teamId, guild, member, instant);
  assert.equal((await deletion.execute(leaderRequest, preview)).reason, 'deletion_members');
  db.prepare('UPDATE teams SET leader_id = ?, leadership_version = 1 WHERE id = ?').run(member, teamId);
  assert.equal((await deletion.execute(leaderRequest, preview)).reason, 'deletion_denied');
  db.prepare(`INSERT INTO team_participation_operations (id,guild_id,user_id,team_id,role_id,kind,state,started_at)
    VALUES (?,?,?,?,?,'join','applying',?)`).run(randomUUID(), guild, visitor, teamId, roleId, instant);
  assert.equal(deletion.preview(adminRequest).reason, 'deletion_participation');
  assert.equal(count(db, 'team_deletions'), 0);
  assert.equal(writer.delete.mock.callCount(), 0);
});

test('reserva impede exclusão simultânea, busca, ingresso e alterações enquanto preserva vínculos', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer, faults } = setup(t, db);
  const preview = deletion.preview(leaderRequest);
  const inProgress = Promise.withResolvers();
  const release = Promise.withResolvers();
  faults.beforeDelete = async (route) => {
    if (route === deletionRoutes[0]) { inProgress.resolve(); await release.promise; }
  };
  const operation = deletion.execute(leaderRequest, preview);
  try {
    await inProgress.promise;
    assert.equal((await deletion.execute(leaderRequest, preview)).reason, 'deletion_busy');
    assert.equal(deletion.preview(adminRequest).reason, 'deletion_busy');
    assert.equal(count(db, 'team_members'), 1);
    const queries = createTeamQueries(db, { rest: writer, guildId: guild });
    assert.equal((await queries.browse()).total, 0);
    assert.equal((await queries.mine(leader)).state, 'deleting');
    const participation = createTeamParticipation(db, { writer, guildId: guild });
    assert.notEqual((await participation.join(guild, visitor, teamId)).result, 'success');
    const management = createTeamManagement(db, { rest: writer, guildId: guild });
    assert.ok((await management.edit(guild, leader, preview.team,
      { name: 'Pixel Forge', recruitment: 'closed', roleIds: [] })).reason);
  } finally { release.resolve(); }
  assert.equal((await operation).result, 'success');
  assert.deepEqual(routes(writer), deletionRoutes);
});

test('bloqueia estrutura inesperada, inclusive canais desconhecidos visíveis apenas no Gateway', async (t) => {
  const cases = [
    ['canal desconhecido via REST', ({ existing }) => { existing.get(externalId).parent_id = categoryId; }],
    ['canal ofuscado via Gateway', ({ faults }) => { faults.gateway = [{ id: externalId, parentId: categoryId }]; }],
    ['canal movido', ({ existing }) => { existing.get(channelIds[1]).parent_id = externalId; }],
    ['canal de outro servidor', ({ existing }) => { existing.get(channelIds[1]).guild_id = id(90); }],
    ['categoria com tipo errado', ({ existing }) => { existing.get(categoryId).type = ChannelType.GuildText; }],
    ['cargo com permissões', ({ roles }) => { roles.at(-1).permissions = String(PermissionFlagsBits.Administrator); }],
    ['cargo usado externamente', ({ existing }) => { existing.get(externalId).permission_overwrites = [{ id: roleId, type: 0 }]; }],
  ];
  for (const [name, alter] of cases) await t.test(name, async (sub) => {
    using db = openDatabase(':memory:');
    const environment = setup(sub, db);
    alter(environment);
    const result = await execute(environment.deletion);
    assert.equal(result.reason, 'deletion_resources');
    assert.equal(result.remaining, 6);
    assert.equal(environment.writer.delete.mock.callCount(), 0);
    assert.equal(db.prepare('SELECT state FROM team_deletions').get().state, 'needs_review');
  });
});

test('protege canais configurados e bloqueia inventário incompleto ou hierarquia incorreta', async (t) => {
  const cases = [
    [{ protectedChannelIds: [channelIds[0]] }, () => {}, 'deletion_resources'],
    [{ gatewayChannels: () => undefined }, () => {}, 'deletion_inventory'],
    [{}, ({ roles }) => { roles.at(-1).position = 20; }, 'deletion_permissions'],
    [{}, ({ roles }) => { roles[1].permissions = '0'; }, 'deletion_permissions'],
  ];
  for (const [config, alter, reason] of cases) {
    using db = openDatabase(':memory:');
    const environment = setup(t, db, { config });
    alter(environment);
    assert.equal((await execute(environment.deletion)).reason, reason);
    assert.equal(environment.writer.delete.mock.callCount(), 0);
  }
});

test('falha parcial persiste ao reabrir e recuperação só exclui o que ainda existe', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gadget-deletion-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, 'gadget.sqlite');
  let state;
  {
    using db = openDatabase(path);
    state = setup(t, db, { others: [member] });
    state.faults.beforeDelete = async (route) => {
      if (route === deletionRoutes[1]) {
        state.existing.delete(channelIds[1]);
        throw new Error('Resposta perdida após remoção simulada');
      }
    };
    const partial = await execute(state.deletion, adminRequest);
    assert.deepEqual([partial.result, partial.removed, partial.remaining], ['failure', 1, 5]);
    assert.equal(count(db, 'team_members'), 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM team_deletion_resources WHERE removed_at IS NOT NULL').get().total, 1);
  }
  {
    using db = openDatabase(path);
    const resumed = setup(t, db, { seeded: true, state });
    assert.deepEqual(routes(resumed.writer), []);
    assert.equal(resumed.deletion.preview(leaderRequest).reason, 'deletion_review');
    assert.deepEqual(resumed.deletion.autocomplete(guild, admin, 'Pixel'), [{ name: 'Pixel Forge · exclusão pendente', value: teamId }]);
    const result = await execute(resumed.deletion, adminRequest);
    assert.equal(result.recovery, true);
    assert.equal(result.result, 'success');
    assert.deepEqual(routes(resumed.writer), deletionRoutes.slice(2));
    assert.equal(count(db, 'team_members'), 0);
  }
});

test('só confirma ausência com código específico e mantém reserva em qualquer outra falha', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer, faults, existing } = setup(t, db);
  faults.beforeGet = async (route) => {
    if (route === deletionRoutes[0]) throw discordError(RESTJSONErrorCodes.MissingAccess, 403);
  };
  assert.equal((await execute(deletion)).remaining, 6);
  assert.deepEqual(routes(writer), []);
  faults.beforeGet = async () => {};
  faults.beforeDelete = async (route) => {
    if (route === deletionRoutes[0]) {
      existing.delete(channelIds[0]);
      throw discordError(RESTJSONErrorCodes.UnknownChannel);
    }
    if (route === deletionRoutes[1]) throw discordError(RESTJSONErrorCodes.UnknownGuild);
  };
  const result = await execute(deletion, adminRequest);
  assert.equal(result.result, 'failure');
  assert.equal(result.removed, 1);
  assert.deepEqual(routes(writer), deletionRoutes.slice(0, 2));
});

test('reavalia categoria e preserva novo canal detectado depois da remoção dos canais registrados', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer, faults } = setup(t, db);
  faults.beforeDelete = async (route) => {
    if (route === deletionRoutes[3]) faults.gateway.push({ id: externalId, parentId: categoryId });
  };
  const result = await execute(deletion);
  assert.deepEqual([result.reason, result.removed, result.remaining], ['deletion_resources', 4, 2]);
  assert.deepEqual(routes(writer), deletionRoutes.slice(0, 4));
});

function panelButton(team) {
  const payload = myTeamMessage(team, team.leader_id);
  return payload.components[0].toJSON().components.flatMap((component) => component.components ?? [])
    .find(({ label }) => label === 'Excluir equipe');
}

function slash(t, number, commandName = 'equipe', actor = leader) {
  return { id: id(number), guildId: guild, user: { id: actor }, channelId: origin, commandName,
    isChatInputCommand: () => true, options: {
      getSubcommandGroup: () => commandName === 'admin' ? 'equipe' : null,
      getSubcommand: () => 'excluir', getString: (key) => key === 'equipe' ? teamId : 'Encerrada @everyone',
    },
    deferReply: t.mock.fn(async function () { this.deferred = true; }), reply: t.mock.fn(), editReply: t.mock.fn() };
}

function click(t, number, customId, actor = leader, ephemeral = true) {
  return { id: id(number), guildId: guild, channelId: origin, customId, user: { id: actor }, client: { user: { id: bot } },
    isButton: () => true, message: { channelId: origin, author: { id: bot }, flags: { has: () => ephemeral } },
    reply: t.mock.fn(), deferReply: t.mock.fn(), deferUpdate: t.mock.fn(), editReply: t.mock.fn() };
}

function confirmation(interaction) {
  const { flags, allowedMentions, components: [box] } = interaction.editReply.mock.calls[0].arguments[0];
  assert.equal(interaction.deferReply.mock.calls[0].arguments[0].flags, MessageFlags.Ephemeral);
  assert.equal(flags, MessageFlags.IsComponentsV2);
  assert.deepEqual(allowedMentions, { parse: [] });
  const json = box.toJSON();
  return { text: json.components.filter(({ content }) => content).map(({ content }) => content).join('\n'),
    ids: json.components.at(-1).components.map(({ custom_id }) => custom_id) };
}

test('Minha equipe oferece o botão vermelho somente ao líder sozinho, e abre confirmação privada', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer } = setup(t, db);
  const queries = createTeamQueries(db, { rest: writer, guildId: guild });
  const team = await queries.mine(leader);
  const button = panelButton(team);
  assert.equal(button.style, ButtonStyle.Danger);
  assert.equal(panelButton({ ...team, memberIds: [leader, member] }), undefined);

  const teamDeletion = createDeletionHandler({ deletion });
  const forged = click(t, 61, button.custom_id, leader, false);
  await handleInteraction(forged, guild, commands, undefined, { teamDeletion });
  assert.equal(forged.reply.mock.callCount(), 1);
  const open = click(t, 62, button.custom_id);
  await handleInteraction(open, guild, commands, undefined, { teamDeletion });
  assert.match(confirmation(open).text, /Excluir equipe/);
  assert.equal(writer.delete.mock.callCount(), 0);
});

test('confirmação de exclusão cancela, expira, recusa terceiros e é de uso único', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer } = setup(t, db);
  const recordAudit = t.mock.fn();
  let clock = 1_000;
  const teamDeletion = createDeletionHandler({ deletion, recordAudit, now: () => clock });
  const teamInvites = createTeamInvites(db, { guildId: guild, rest: writer });
  const context = { teamDeletion, teamInvites };
  async function open(interactionId) {
    const cmd = slash(t, interactionId);
    await handleInteraction(cmd, guild, commands, recordAudit, context);
    return confirmation(cmd).ids;
  }

  const [old, cancel] = await open(71);
  await teamDeletion.respond(click(t, 72, cancel));
  await teamDeletion.respond(click(t, 73, old));
  const [expired] = await open(74);
  clock += 300_000;
  await teamDeletion.respond(click(t, 75, expired));
  const [valid] = await open(76);
  await teamDeletion.respond(click(t, 77, valid, member));
  assert.deepEqual(routes(writer), []);
  await teamDeletion.respond(click(t, 78, valid));
  await teamDeletion.respond(click(t, 79, valid));
  assert.deepEqual(routes(writer), deletionRoutes);
  const events = recordAudit.mock.calls.map(({ arguments: [event] }) => event);
  assert.equal(events.filter(({ metadata }) => metadata.cancelled).length, 1);
  assert.equal(events.filter(({ result }) => result === 'denied').length, 4);
  assert.equal(events.filter(({ result }) => result === 'success').length, 1);
});

test('autocomplete, comandos e /help respeitam autorização e a auditoria preserva histórico e motivo', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer } = setup(t, db, { others: [member] });
  for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, () => {});
  const auditRest = {
    get: async () => ({ id: origin, guild_id: guild, type: ChannelType.GuildText, permission_overwrites: [{ id: guild, type: 0, deny: '1024', allow: '0' }] }),
    post: t.mock.fn(),
  };
  const recordAudit = createAuditService(db, { guildId: guild, rest: auditRest, logChannelId: origin, commands });
  const teamInvites = createTeamInvites(db, { guildId: guild, rest: writer });
  const teamDeletion = createDeletionHandler({ deletion, recordAudit });
  const context = { teamDeletion, teamInvites, adminUserIds: [admin] };
  async function send(interaction) { await handleInteraction(interaction, guild, commands, recordAudit, context); }

  const autocomplete = (actor) => ({
    ...slash(t, 81, 'admin', actor), isAutocomplete: () => true, respond: t.mock.fn(),
    options: { ...slash(t, 81, 'admin').options, getFocused: () => ({ name: 'equipe', value: 'forge' }) },
  });
  const privateResults = autocomplete(member);
  await send(privateResults);
  assert.deepEqual(privateResults.respond.mock.calls[0].arguments[0], []);
  const authorizedResults = autocomplete(admin);
  await send(authorizedResults);
  assert.deepEqual(authorizedResults.respond.mock.calls[0].arguments[0], [{ name: 'Pixel Forge', value: teamId }]);

  for (const [actor, seesLeader, seesAdmin] of [[leader, true, false], [admin, false, true], [member, false, false]]) {
    const help = slash(t, 82, 'help', actor);
    help.options = undefined;
    await send(help);
    const text = JSON.stringify(help.reply.mock.calls[0].arguments[0]);
    assert.equal(text.includes('/equipe excluir'), seesLeader);
    assert.equal(text.includes('/admin equipe excluir'), seesAdmin);
  }

  const denied = slash(t, 83, 'admin', member);
  await send(denied);
  assert.match(denied.reply.mock.calls[0].arguments[0].content, /permissão/);
  const ordinary = slash(t, 84, 'equipe', member);
  await send(ordinary);
  assert.match(ordinary.reply.mock.calls[0].arguments[0].content, /permissão/);
  const allowed = slash(t, 85, 'admin', admin);
  await send(allowed);
  const { ids: [confirm], text } = confirmation(allowed);
  assert.match(text, /Integrantes afetados:\*\* 2/);
  assert.match(text, /Motivo:\*\* Encerrada ＠everyone/);
  assert.match(text, /não poderá ser desfeita/);
  assert.equal(count(db, 'teams'), 1);

  const confirmAction = click(t, 86, confirm, admin);
  await send(confirmAction);
  await send(confirmAction);
  assert.equal(count(db, 'teams'), 0);
  const [logged] = db.prepare("SELECT * FROM audit_logs WHERE action = 'team.delete' AND result = 'success'").all();
  assert.equal(logged.team_id, teamId);
  assert.deepEqual(JSON.parse(logged.metadata), { name: 'Pixel Forge', motive: 'Encerrada @everyone',
    mode: 'admin', affected: 2, removed: 6, remaining: 0 });
  const message = auditRest.post.mock.calls.map(({ arguments: [, { body }] }) => body)
    .find((body) => JSON.stringify(body.components).includes('Equipe excluída'));
  assert.deepEqual(message.allowed_mentions, { parse: [], users: [], roles: [], replied_user: false });
  const auditText = JSON.stringify(message.components);
  assert.match(auditText, /Motivo:\*\* Encerrada ＠everyone/);
  assert.ok(auditText.includes(`<@${admin}>`) && auditText.includes(`<#${origin}>`));
  assert.match(auditText, /\(BRT\)/);
});

test('revalida o cargo após apagar a categoria e bloqueia um cargo modificado nesse intervalo', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer, faults, roles } = setup(t, db);
  faults.beforeDelete = async (route) => {
    if (route === deletionRoutes[4]) roles.at(-1).permissions = String(PermissionFlagsBits.ManageChannels);
  };
  const result = await execute(deletion);
  assert.deepEqual([result.reason, result.removed, result.remaining], ['deletion_resources', 5, 1]);
  assert.deepEqual(routes(writer), deletionRoutes.slice(0, 5));
  assert.equal(count(db, 'team_members'), 1);
});

test('reserva interrompida em running exige encaminhamento explícito antes da recuperação', async (t) => {
  using db = openDatabase(':memory:');
  const state = setup(t, db);
  state.faults.beforeDelete = async () => { throw new Error('Falha simulada'); };
  assert.equal((await execute(state.deletion)).result, 'failure');
  db.prepare("UPDATE team_deletions SET state = 'running' WHERE guild_id = ? AND team_id = ?").run(guild, teamId);

  const resumed = setup(t, db, { state, seeded: true });
  assert.equal(resumed.deletion.preview(adminRequest).reason, 'deletion_busy');
  assert.deepEqual(routes(resumed.writer), []);
  db.prepare("UPDATE team_deletions SET state = 'needs_review' WHERE guild_id = ? AND team_id = ?").run(guild, teamId);
  assert.equal((await execute(resumed.deletion, adminRequest)).result, 'success');
});

test('auditoria grava falha parcial e retomada com seus motivos e progresso', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer, faults } = setup(t, db);
  for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, () => {});
  const recordAudit = createAuditService(db, { guildId: guild, commands });
  const teamDeletion = createDeletionHandler({ deletion, recordAudit });
  const teamInvites = createTeamInvites(db, { guildId: guild, rest: writer });
  const context = { teamDeletion, teamInvites, adminUserIds: [admin] };
  faults.beforeDelete = async (route) => {
    if (route === deletionRoutes[1]) throw new Error('Falha simulada');
  };
  const open = slash(t, 90);
  await handleInteraction(open, guild, commands, recordAudit, context);
  await teamDeletion.respond(click(t, 91, confirmation(open).ids[0]));
  const partial = db.prepare("SELECT metadata FROM audit_logs WHERE action = 'team.delete' AND result = 'failure'").get();
  assert.deepEqual(JSON.parse(partial.metadata), { name: 'Pixel Forge', reason: 'deletion_failed', mode: 'leader',
    affected: 1, removed: 1, remaining: 5 });

  faults.beforeDelete = async () => {};
  const recovery = slash(t, 92, 'admin', admin);
  await handleInteraction(recovery, guild, commands, recordAudit, context);
  assert.match(confirmation(recovery).text, /retomar a exclusão/);
  await teamDeletion.respond(click(t, 93, confirmation(recovery).ids[0], admin));
  const completed = db.prepare("SELECT metadata FROM audit_logs WHERE action = 'team.delete' AND result = 'success'").get();
  assert.equal(JSON.parse(completed.metadata).recovery, true);
  assert.equal(count(db, 'team_deletions'), 0);
});

test('renomear preserva os recursos e a exclusão posterior ainda usa os IDs originais', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer, existing, roles } = setup(t, db);
  existing.get(categoryId).name = teamCategoryName('Pixel Forge');
  roles.find(({ id }) => id === roleId).name = 'Pixel Forge';
  writer.patch = async (route, { body }) => {
    assert.equal(db.isTransaction, false);
    const resource = route === roleRoute ? roles.find(({ id }) => id === roleId) : existing.get(categoryId);
    Object.assign(resource, body);
    return resource;
  };
  const management = createTeamManagement(db, { guildId: guild, rest: writer, writer, botUserId: () => bot });
  const { team } = await management.editSnapshot(guild, leader);
  const renamed = await management.edit(guild, leader, team,
    { name: 'Dream Studio', description: null, recruitment: 'open', roleIds: [] },
    { interactionId: id(100), channelId: origin });
  assert.equal(renamed.newName, 'Dream Studio');
  assert.equal(existing.get(categoryId).name, teamCategoryName('Dream Studio'));
  assert.equal((await execute(deletion)).result, 'success');
  assert.deepEqual(routes(writer), deletionRoutes);
  assert.deepEqual([...existing.keys()], [externalId]);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('falha ao auditar a exclusão conserva os vínculos até reconciliar os recursos removidos', async (t) => {
  using db = openDatabase(':memory:');
  const { deletion, writer } = setup(t, db);
  for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, () => {});
  const recordAudit = createAuditService(db, { guildId: guild, commands });
  const journal = (interactionId, actorUserId) => {
    const source = { guildId: guild, origin: 'button', interactionId, actorUserId, channelId: origin };
    return mutationAudit(recordAudit, source, 'team.delete', (result) => ({
      ...source, action: 'team.delete', result: result.result, teamId: result.team.id,
      metadata: { name: result.team.name, affected: result.occupied, reason: result.reason, recovery: result.recovery },
    }));
  };
  db.exec(`CREATE TRIGGER test_delete_audit BEFORE INSERT ON audit_logs
    WHEN NEW.action = 'team.delete' AND NEW.result = 'success'
    BEGIN SELECT RAISE(ABORT, 'Falha simulada'); END`);
  const failed = await deletion.execute(leaderRequest, deletion.preview(leaderRequest), journal(id(90), leader));
  assert.equal(failed.result, 'failure');
  assert.equal(count(db, 'team_members'), 1);
  assert.equal(db.prepare('SELECT state FROM team_deletions').get().state, 'needs_review');
  assert.equal(db.prepare('SELECT count(*) AS n FROM team_deletion_resources WHERE removed_at IS NOT NULL').get().n, 6);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE result = 'success'").get().n, 0);
  db.exec('DROP TRIGGER test_delete_audit');
  const recovered = await deletion.execute(adminRequest, deletion.preview(adminRequest), journal(id(91), admin));
  assert.equal(recovered.result, 'success');
  assert.equal(count(db, 'team_members'), 0);
  assert.deepEqual(routes(writer), deletionRoutes);
  assert.equal(db.prepare("SELECT operation_id FROM audit_logs WHERE result = 'success'").get().operation_id, teamId);
});
