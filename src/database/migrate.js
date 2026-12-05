import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

const migrationsDirectory = new URL('./migrations/', import.meta.url);

export function migrate(database, directory = migrationsDirectory) {
  const migrations = readdirSync(directory)
    .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
    .sort()
    .map((name) => {
      const sql = readFileSync(new URL(name, directory), 'utf8').replaceAll('\r\n', '\n');
      const checksum = createHash('sha256').update(sql).digest('hex');
      return { name, version: Number(name.slice(0, 3)), sql, checksum };
    });

  if (migrations.length === 0 || migrations.some(({ version }, index) => version !== index + 1)) {
    throw new Error('Numeração inválida nas migrações SQLite.');
  }

  database.exec('BEGIN IMMEDIATE');
  try {
    database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TEXT NOT NULL
      ) STRICT
    `);
    const applied = database.prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version').all();
    for (const [index, { version, name, checksum }] of applied.entries()) {
      const migration = migrations[index];
      if (migration?.version !== version || migration.name !== name || migration.checksum !== checksum) {
        throw new Error('Histórico de migrações SQLite incompatível.');
      }
    }

    const register = database.prepare('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)');
    for (const { version, name, sql, checksum } of migrations.slice(applied.length)) {
      database.exec(sql);
      register.run(version, name, checksum, new Date().toISOString());
    }
    database.exec('COMMIT');
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}
