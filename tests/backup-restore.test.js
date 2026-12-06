import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openDatabase } from '../src/database/connection.js';

test('backup consistente restaura dados, auditoria e reservas em um banco independente', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gadget-backup-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const original = join(directory, 'original.sqlite');
  const snapshot = join(directory, 'backup.sqlite');
  const restored = join(directory, 'restaurado.sqlite');
  const time = '2026-12-05T23:00:00.000Z';
  const guild = '123456789012345678';
  const actor = '123456789012345679';
  const target = '123456789012345680';
  const interaction = '123456789012345681';
  const role = '123456789012345682';
  const category = '123456789012345683';
  const op = '3d7d5819-5eca-4cf0-8442-eacf5510d7cc';
  const team = '2710f48f-f08b-4b1c-90f1-e948a7b61d19';
  const contents = (db) => ({
    migrations: db.prepare('SELECT * FROM schema_migrations ORDER BY version').all(),
    teams: db.prepare('SELECT * FROM teams').all(),
    members: db.prepare('SELECT * FROM team_members').all(),
    pending: db.prepare('SELECT * FROM team_participation_operations').all(),
    intents: db.prepare('SELECT * FROM audit_operation_intents').all(),
    audit: db.prepare('SELECT * FROM audit_logs').all(),
  });
  let expected;

  {
    using db = openDatabase(original);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('BEGIN');
    db.prepare(`INSERT INTO teams (id,guild_id,name,normalized_name,leader_id,recruitment,state,creation_stage,
      role_id,category_id,created_at,updated_at) VALUES (?,?,'Pixel Forge','pixel forge',?,'open','active','finalize',?,?,?,?)`)
      .run(team, guild, actor, role, category, time, time);
    db.prepare('INSERT INTO team_members VALUES (?,?,?,?)').run(team, guild, actor, time);
    db.prepare(`INSERT INTO team_participation_operations (id,guild_id,user_id,team_id,role_id,kind,state,started_at)
      VALUES (?,?,?,?,?,'join','needs_review',?)`).run(op, guild, target, team, role, time);
    db.prepare(`INSERT INTO audit_operation_intents (guild_id,interaction_id,operation_id,kind,team_id,started_at)
      VALUES (?,?,?,'team.join',?,?)`).run(guild, interaction, op, team, time);
    db.prepare(`INSERT INTO audit_logs (id,occurred_at,guild_id,interaction_id,team_id,action,origin,result,metadata,operation_id)
      VALUES (?,?,?,?,?,'team.join','button','failure','{}',?)`).run('audit-backup-test', time, guild, interaction, team, op);
    db.exec('COMMIT');
    expected = contents(db);
  }

  {
    using source = new DatabaseSync(original, { readOnly: true });
    await backup(source, snapshot);
  }
  copyFileSync(snapshot, restored);
  using db = openDatabase(restored);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(contents(db), expected);
});
