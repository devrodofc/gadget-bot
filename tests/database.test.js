import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { commands } from '../src/commands/registry.js';
import { openDatabase } from '../src/database/connection.js';
import { migrate } from '../src/database/migrate.js';
import { createAuditService } from '../src/services/audit.js';

function temporaryDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), 'gadget-bot-'));
  t.after(() => rmSync(directory, { recursive: true }));
  return directory;
}

test('inicializa o banco, habilita chaves estrangeiras e reaplica migrações com segurança', () => {
  using database = openDatabase(':memory:');
  assert.equal(database.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM audit_logs').get().count, 0);

  const ledger = database.prepare('SELECT * FROM schema_migrations');
  const applied = ledger.all();
  assert.deepEqual(applied.map(({ version, name }) => [version, name]), [
    [1, '001_initial.sql'], [2, '002_audit_channel_id.sql'],
    [3, '003_team_panels.sql'],
    [4, '004_teams.sql'],
    [5, '005_team_participation.sql'],
    [6, '006_team_invites.sql'],
    [7, '007_team_leadership.sql'], [8, '008_team_deletions.sql'], [9, '009_team_renames.sql'], [10, '010_admin_participation.sql'], [11, '011_transactional_audit.sql'],
    [12, '012_member_reconciliation.sql'],
    [13, '013_leadership_recovery.sql'],
  ]);
  assert.match(applied[0].applied_at, /Z$/);
  migrate(database);
  assert.deepEqual(ledger.all(), applied);
});

test('adiciona channel_id sem alterar registros ou o histórico da migração original', (t) => {
  const directory = temporaryDirectory(t);
  const initialMigration = new URL('../src/database/migrations/001_initial.sql', import.meta.url);
  copyFileSync(initialMigration, join(directory, '001_initial.sql'));
  using database = new DatabaseSync(':memory:');
  migrate(database, pathToFileURL(`${directory}/`));
  database.prepare(`
    INSERT INTO audit_logs (id, occurred_at, guild_id, actor_user_id, action, origin, result, metadata)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run('original', '2026-12-06T01:06:45.000Z', '123456789012345678', '123456789012345679',
    'command.execute', 'slash_command', 'success', '{"command":"help"}');
  const original = database.prepare('SELECT * FROM audit_logs').get();
  const applied = database.prepare('SELECT * FROM schema_migrations WHERE version = 1').get();

  migrate(database);

  const { channel_id: channelId, operation_id: operationId, publication_pending: pending, automatic_key: automaticKey, ...preserved } = database.prepare('SELECT * FROM audit_logs').get();
  assert.equal(channelId, null);
  assert.equal(operationId, null);
  assert.equal(pending, 0);
  assert.equal(automaticKey, null);
  assert.deepEqual(preserved, { ...original });
  assert.deepEqual(database.prepare('SELECT * FROM schema_migrations WHERE version = 1').get(), applied);
});

test('reverte todas as migrações pendentes de um lote quando uma falha', (t) => {
  const directory = temporaryDirectory(t);
  writeFileSync(join(directory, '001_valid.sql'), 'CREATE TABLE example (id INTEGER);');
  writeFileSync(join(directory, '002_invalid.sql'), 'INVALID SQL;');
  using database = new DatabaseSync(':memory:');

  assert.throws(() => migrate(database, pathToFileURL(`${directory}/`)), /syntax error/);
  assert.equal(database.isTransaction, false);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM sqlite_schema').get().count, 0);
});

test('recusa um histórico divergente e preserva o banco existente', () => {
  using database = openDatabase(':memory:');
  database.prepare('UPDATE schema_migrations SET checksum = ? WHERE version = ?').run('divergente', 1);
  assert.throws(() => migrate(database), /Histórico de migrações SQLite incompatível/);
  assert.equal(database.prepare('SELECT checksum FROM schema_migrations').get().checksum, 'divergente');
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM audit_logs').get().count, 0);
});

test('preserva registros e IDs grandes como TEXT após fechar e reabrir o arquivo', async (t) => {
  t.mock.method(console, 'info', () => {});
  t.mock.method(console, 'warn', () => {});
  const directory = temporaryDirectory(t);
  const path = join(directory, 'data', 'gadget.sqlite');
  const guildId = '18446744073709551615';
  const actorUserId = '18446744073709551614';
  const channelId = '18446744073709551612';

  {
    using database = openDatabase(path);
    const recordAudit = createAuditService(database, { commands, guildId });
    await recordAudit({
      action: 'command.execute', origin: 'slash_command', result: 'success',
      guildId, actorUserId, channelId, interactionId: '18446744073709551613',
      metadata: { command: 'help' },
    });
  }

  if (process.platform !== 'win32') {
    assert.equal(statSync(path).mode & 0o777, 0o600);
  }

  using reopened = openDatabase(path);
  const row = reopened.prepare('SELECT *, typeof(guild_id) AS id_type, typeof(channel_id) AS channel_type FROM audit_logs').get();
  assert.equal(row.guild_id, guildId);
  assert.equal(row.actor_user_id, actorUserId);
  assert.equal(row.interaction_id, '18446744073709551613');
  assert.equal(row.id_type, 'text');
  assert.equal(row.channel_id, channelId);
  assert.equal(row.channel_type, 'text');
  assert.equal(new Date(row.occurred_at).toISOString(), row.occurred_at);
  assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get().count, 13);
});

test('migra bancos das versões 004, 007 e 012 e preserva vínculos e reservas após a reabertura', (t) => {
  const base = temporaryDirectory(t);
  const source = new URL('../src/database/migrations/', import.meta.url);
  const guild = '123456789012345678';
  const leader = '123456789012345679';
  const team = 'd7596721-712a-495f-8e6f-437fef606231';
  const actor = '123456789012345699';
  const role = '123456789012345680';
  const now = '2026-12-05T21:00:00.000Z';

  for (const version of [4, 7, 12]) {
    const directory = join(base, String(version));
    mkdirSync(directory);
    for (const file of readdirSync(source).sort().slice(0, version)) {
      copyFileSync(new URL(file, source), join(directory, file));
    }
    const path = join(base, `v${version}.sqlite`);
    {
      using old = new DatabaseSync(path, { enableForeignKeyConstraints: true });
      migrate(old, pathToFileURL(`${directory}/`));
      old.exec('BEGIN');
      old.prepare(`INSERT INTO teams (id,guild_id,name,normalized_name,leader_id,recruitment,state,creation_stage,role_id,category_id,created_at,updated_at)
        VALUES (?,?,'Pixel Forge','pixel forge',?,'open','active','finalize',?,?,?,?)`)
        .run(team, guild, leader, role, '123456789012345681', now, now);
      old.prepare('INSERT INTO team_members VALUES (?, ?, ?, ?)').run(team, guild, leader, now);
      old.exec('COMMIT');
      if (version === 12) old.prepare('UPDATE teams SET leadership_review_at = ?').run(now);
      if (version >= 7) {
        old.prepare(`INSERT INTO team_participation_operations
          (id,guild_id,user_id,team_id,role_id,kind,state,started_at,actor_id)
          VALUES (?, ?, ?, ?, ?, 'join', 'needs_review', ?, ?)`).run(team, guild, actor, team, role, now, actor);
      }
    }
    using db = openDatabase(path);
    assert.equal(db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version, 13);
    assert.equal(db.prepare('SELECT user_id FROM team_members').get().user_id, leader);
    assert.equal(db.prepare('SELECT management_version FROM teams').get().management_version, 0);
    if (version >= 7) {
      const pending = db.prepare('SELECT user_id, state, admin_motive FROM team_participation_operations').get();
      assert.deepEqual({ ...pending }, { user_id: actor, state: 'needs_review', admin_motive: null });
    }
    const review = db.prepare('SELECT leadership_review_until, leadership_abandoned, leadership_returned_at FROM teams').get();
    assert.equal(review.leadership_review_until, version === 12 ? '2026-12-06T21:00:00.000Z' : null);
    assert.equal(review.leadership_abandoned, 0);
    assert.equal(review.leadership_returned_at, null);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const ledger = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    migrate(db);
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations ORDER BY version').all(), ledger);
  }
});
