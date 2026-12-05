import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { migrate } from './migrate.js';

const databasePath = fileURLToPath(new URL('../../data/gadget.sqlite', import.meta.url));

export function openDatabase(path = databasePath) {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    closeSync(openSync(path, 'a', 0o600));
  }

  const database = new DatabaseSync(path, {
    enableForeignKeyConstraints: true,
    allowExtension: false,
    timeout: 500,
  });

  try {
    migrate(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
