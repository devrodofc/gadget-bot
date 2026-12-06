import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ChannelType, PermissionFlagsBits, Routes } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { openDatabase } from '../src/database/connection.js';
import { createAdminInterventions, interventionAudit } from '../src/modules/teams/admin-interventions.js';
import { createTeamChannelPrivacy } from '../src/modules/teams/channel-privacy.js';
import { createTeamCooldowns } from '../src/modules/teams/cooldowns.js';
import { createTeamInvites } from '../src/modules/teams/invites.js';
import { createTeamParticipation } from '../src/modules/teams/participation.js';
import { createTeamPanelService } from '../src/modules/teams/panel.js';
import { teamChannels } from '../src/modules/teams/creation-rules.js';
import { createAuditService } from '../src/services/audit.js';
import { mutationAudit } from '../src/services/mutation-audit.js';

const id = (n) => String(123456789012345600n + BigInt(n));
const guildId = id(1), leader = id(2), player = id(3), admin = id(4), outsider = id(5);
const roleId = id(6), bot = id(7), categoryId = id(8), logChannelId = id(9);
const teamId = '1de1ccee-65d0-4ce1-824f-19ab34d3aa45';
const timestamp = '2026-12-05T23:00:00.000Z';
const clock = () => Date.parse(timestamp);
const source = { guildId, interactionId: id(20), actorUserId: admin, channelId: id(10), origin: 'button' };
const role = { id: roleId, managed: false, mentionable: false, permissions: '0' };
const deny = { id: guildId, type: 0, deny: '1024', allow: '0' };
const grant = (id, type) => ({ id, type, allow: '1024', deny: '0' });

function seed(db) {
  db.exec('BEGIN');
  db.prepare(`INSERT INTO teams (id,guild_id,name,normalized_name,leader_id,recruitment,state,creation_stage,role_id,category_id,created_at,updated_at)
    VALUES (?,?,'Pixel Forge','pixel forge',?,'open','active','finalize',?,?,?,?)`)
    .run(teamId, guildId, leader, roleId, categoryId, timestamp, timestamp);
  db.prepare('INSERT INTO team_members VALUES (?,?,?,?)').run(teamId, guildId, leader, timestamp);
  teamChannels.forEach(({ purpose }, index) =>
    db.prepare('INSERT INTO team_channels VALUES (?,?,?)').run(teamId, id(31 + index), purpose));
  db.exec('COMMIT');
}

function quiet(t) {
  for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, () => {});
}

function record(database, options = {}) {
  return createAuditService(database, { guildId, commands, ...options });
}

function failureTrigger(db, when) {
  db.exec(`CREATE TRIGGER fail_audit BEFORE INSERT ON audit_logs WHEN ${when}
    BEGIN SELECT RAISE(ABORT, 'Falha simulada da auditoria'); END`);
}

test('reset de cooldown e emissão de convite revertem se a gravação da auditoria falhar', async (t) => {
  using db = openDatabase(':memory:');
  quiet(t);
  seed(db);
  const recordAudit = record(db);
  const rest = { get: async () => ({ user: { id: player } }) };
  const participation = createTeamParticipation(db, { guildId, clock });
  const interventions = createAdminInterventions(db, { guildId, participation, adminUserIds: [admin], clock });
  const cooldowns = createTeamCooldowns(db);
  cooldowns.apply(guildId, player, 'voluntary_leave', clock());
  const request = { guild: guildId, actor: admin, user: player, kind: 'reset', motive: 'Revisão' };
  const resetAudit = mutationAudit(recordAudit, source, 'team.admin.reset', (outcome) => interventionAudit(request, source, outcome));

  failureTrigger(db, "NEW.action = 'team.admin.reset'");
  await assert.rejects(interventions.execute(request, interventions.preview(request), source, resetAudit), /Falha simulada/);
  assert.ok(cooldowns.active(guildId, player, clock()));
  assert.equal(db.prepare('SELECT count(*) AS n FROM audit_logs').get().n, 0);
  db.exec('DROP TRIGGER fail_audit');
  assert.equal((await interventions.execute(request, interventions.preview(request), source, resetAudit)).result, 'success');
  assert.equal(cooldowns.active(guildId, player, clock()), undefined);

  const inviteAudit = mutationAudit(recordAudit, source, 'team.invite.send', (invite) => ({
    ...source, action: 'team.invite.send', result: 'success', teamId: invite.team.id, metadata: { inviteId: invite.id },
  }));
  failureTrigger(db, "NEW.action = 'team.invite.send'");
  const invites = createTeamInvites(db, { guildId, rest, clock });
  await assert.rejects(invites.issue(leader, player, inviteAudit), /Falha simulada/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM team_invites').get().n, 0);
  db.exec('DROP TRIGGER fail_audit');
  assert.ok((await invites.issue(leader, player, inviteAudit)).id);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action = 'team.invite.send'").get().n, 1);
});

test('finalização interrompida conserva intenção e reserva até reconciliar após reabrir', async (t) => {
  quiet(t);
  const dir = mkdtempSync(join(tmpdir(), 'gadget-audit-restart-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'bot.sqlite');
  let operationId;
  let externalRole = false;
  const request = { guild: guildId, actor: admin, user: player, kind: 'join', motive: 'Revisão' };
  {
    using db = openDatabase(file);
    seed(db);
    failureTrigger(db, "NEW.action = 'team.admin.join'");
    const audit = mutationAudit(record(db), source, 'team.admin.join', (result) => interventionAudit(request, source, result));
    const writer = {
      get: async () => role,
      put: t.mock.fn(async () => {
        assert.equal(db.isTransaction, false);
        assert.equal(db.prepare('SELECT operation_id FROM audit_operation_intents').get().operation_id,
          db.prepare('SELECT id FROM team_participation_operations').get().id);
        externalRole = true;
      }),
    };
    const participation = createTeamParticipation(db, { guildId, writer, clock });
    const result = await participation.adminChange('join', guildId, player, teamId, undefined,
      { ...source, actor: admin, roleId, name: 'Pixel Forge', version: 0, motive: request.motive }, audit);
    assert.equal(result.reason, 'participation_review');
    assert.equal(writer.put.mock.callCount(), 1);
    operationId = result.operationId;
    assert.equal(db.prepare('SELECT state FROM team_participation_operations').get().state, 'needs_review');
    assert.equal(db.prepare('SELECT 1 FROM team_members WHERE user_id = ?').get(player), undefined);
    assert.equal(db.prepare("SELECT 1 FROM audit_logs WHERE result = 'success'").get(), undefined);
    db.exec('DROP TRIGGER fail_audit');
  }
  {
    using reopened = openDatabase(file);
    const rest = { get: async (route) => route === Routes.guildRoles(guildId) ? [role] :
      { user: { id: player }, roles: externalRole ? [roleId] : [] } };
    const participation = createTeamParticipation(reopened, { guildId, clock });
    const interventions = createAdminInterventions(reopened, { guildId, participation, adminUserIds: [admin], rest });
    const audit = record(reopened);
    const reconciled = await interventions.recover(operationId, audit);
    assert.equal(reconciled.result, 'success');
    assert.equal(reopened.prepare('SELECT 1 FROM team_participation_operations').get(), undefined);
    assert.ok(reopened.prepare('SELECT 1 FROM team_members WHERE user_id = ?').get(player));
    for (const event of interventionAudit(request, source, reconciled, 'recovered')) {
      await audit(event);
      await audit(event);
    }
    const results = reopened.prepare("SELECT action, operation_id FROM audit_logs WHERE result = 'success' ORDER BY action").all();
    assert.deepEqual(results.map((row) => ({ ...row })), [
      { action: 'team.admin.join', operation_id: operationId },
      { action: 'team.admin.recovered', operation_id: operationId },
    ]);
    assert.equal((await interventions.recover(operationId, audit)).reason, 'stale_confirmation');
  }
});

test('a publicação do painel persiste intenção antes do POST e reverte o painel se a auditoria falhar', async (t) => {
  using db = openDatabase(':memory:');
  quiet(t);
  failureTrigger(db, "NEW.action = 'command.execute'");
  const dst = id(40);
  const botMember = { id: bot };
  const channel = { id: dst, guildId, type: ChannelType.GuildText, permissionsFor: () => ({ has: () => true }) };
  const client = { user: botMember, guilds: { fetch: async () =>
    ({ id: guildId, members: { fetchMe: async () => botMember }, channels: { fetch: async () => channel } }) } };
  const publisher = { post: t.mock.fn(async (_route, { body }) => {
    assert.equal(db.isTransaction, false);
    assert.equal(db.prepare('SELECT operation_id FROM audit_operation_intents').get().operation_id, body.nonce);
    return { id: id(41), channel_id: dst, author: botMember };
  }) };
  const panel = createTeamPanelService(db, { guildId, channelId: dst, client, publisher });
  const journal = mutationAudit(record(db), { ...source, origin: 'slash_command' }, 'admin.panel.publish', ({ outcome }) => ({
    ...source, origin: 'slash_command', result: 'info', action: 'command.execute', metadata: { command: 'admin painel publicar', outcome },
  }));
  await assert.rejects(panel.publish(guildId, journal), /Falha simulada/);
  assert.equal(db.prepare('SELECT 1 FROM team_panels').get(), undefined);
  assert.ok(db.prepare('SELECT 1 FROM team_panel_publications').get());
  await assert.rejects(panel.publish(guildId, journal), /aguardando confirmação/);
  assert.equal(publisher.post.mock.callCount(), 1);
});

test('publicação reivindica um registro já confirmado e uma falha de envio preserva o SQLite', async (t) => {
  using db = openDatabase(':memory:');
  quiet(t);
  const rest = {
    get: async () => ({ id: logChannelId, guild_id: guildId, type: ChannelType.GuildText, permission_overwrites: [deny] }),
    post: t.mock.fn(async () => {
      assert.equal(db.isTransaction, false);
      throw new Error('Timeout simulado');
    }),
  };
  const audit = record(db, { rest, logChannelId });
  const event = { ...source, action: 'team.invite.decline', result: 'success', metadata: {} };
  db.exec('BEGIN');
  audit.persist(event);
  db.exec('COMMIT');
  failureTrigger(db, "NEW.action = 'team.invite.decline'");
  await Promise.all([audit(event), audit(event)]);
  assert.equal(rest.post.mock.callCount(), 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM audit_logs').get().n, 1);
  assert.equal(db.prepare('SELECT publication_pending FROM audit_logs').get().publication_pending, 0);
});

test('auditoria conserva logs de canais com grants inesperados e mantém avisos para IDs autorizados', async (t) => {
  using db = openDatabase(':memory:');
  quiet(t);
  let overwrites = [deny];
  let everyone = 0n;
  const rest = {
    get: async () => ({ id: logChannelId, guild_id: guildId, type: ChannelType.GuildText, permission_overwrites: overwrites }),
    post: t.mock.fn(),
  };
  const audit = record(db, { rest, logChannelId, adminUserIds: [admin], botUserId: () => bot, everyonePermissions: () => everyone });
  const event = { ...source, action: 'team.manage.expel', result: 'success', metadata: { name: 'Pixel Forge', motive: 'Revisão' } };
  for (const [index, entry] of [grant(roleId, 0), grant(outsider, 1)].entries()) {
    overwrites = [deny, entry];
    await audit({ ...event, interactionId: id(50 + index) });
  }
  overwrites = [deny, grant(admin, 1), grant(bot, 1)];
  everyone = PermissionFlagsBits.Administrator;
  await audit({ ...event, interactionId: id(52) });
  assert.equal(rest.post.mock.callCount(), 0);
  everyone = 0n;
  await audit({ ...event, interactionId: id(53) });
  assert.equal(db.prepare('SELECT count(*) AS n FROM audit_logs').get().n, 4);
  assert.equal(rest.post.mock.callCount(), 1);
  assert.deepEqual(rest.post.mock.calls[0].arguments[1].body.allowed_mentions.users, [admin]);
});

test('ingresso identifica concessões de outros cargos ou membros e canais fora da categoria', async (t) => {
  using db = openDatabase(':memory:');
  quiet(t);
  seed(db);
  const acl = [deny, grant(roleId, 0), grant(bot, 1)];
  const category = { id: categoryId, guild_id: guildId, type: ChannelType.GuildCategory, permission_overwrites: acl };
  const entries = [category, ...teamChannels.map(({ type }, index) => ({
    id: id(31 + index), guild_id: guildId, parent_id: categoryId, type, permission_overwrites: acl,
  }))];
  const rest = { get: async () => entries };
  const checkTeamPrivacy = createTeamChannelPrivacy(db, { guildId, rest, botUserId: () => bot, everyonePermissions: () => 0n });
  const writer = { get: async () => role, put: t.mock.fn() };
  const participation = createTeamParticipation(db, { guildId, writer, checkTeamPrivacy, clock });
  for (const entry of [grant(id(80), 0), grant(outsider, 1)]) {
    entries[1].permission_overwrites = [...acl, entry];
    assert.equal((await participation.join(guildId, player, teamId)).reason, 'unsafe_team_channels');
  }
  entries[1].permission_overwrites = acl;
  entries[1].parent_id = id(80);
  assert.equal((await participation.join(guildId, player, teamId)).reason, 'unsafe_team_channels');
  entries[1].parent_id = categoryId;
  entries[1].permission_overwrites = acl.slice(0, -1);
  assert.equal((await participation.join(guildId, player, teamId)).reason, 'unsafe_team_channels');
  assert.equal(writer.put.mock.callCount(), 0);
  entries[1].permission_overwrites = acl;
  assert.equal((await participation.join(guildId, player, teamId)).result, 'success');
});
