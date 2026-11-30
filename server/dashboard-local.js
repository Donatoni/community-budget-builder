import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname } from 'node:path';

const RUN = Symbol('run');

// Apply each file in migrations/ once, like Wrangler does for D1. Databases made before
// this table existed simply re-run 0001 and 0002 (both idempotent) once and record them.
function migrate(sqlite) {
  sqlite.exec('CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set(sqlite.prepare('SELECT name FROM local_migrations').all().map(row => row.name));
  const migrations = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
    if (applied.has(file)) continue;
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      sqlite.exec(readFileSync(new URL(file, migrations), 'utf8'));
      sqlite.prepare('INSERT INTO local_migrations (name, applied_at) VALUES (?, ?)').run(file, new Date().toISOString());
      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw new Error(`Local migration ${file} failed: ${error.message}`, { cause: error });
    }
  }
}

export function localDatabase(filename = '.cache/dashboard.sqlite') {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const sqlite = new DatabaseSync(filename);
  sqlite.exec('PRAGMA journal_mode = WAL');
  sqlite.exec('PRAGMA busy_timeout = 5000');
  migrate(sqlite);
  // Results follow D1's shape: run() resolves to { success, meta: { changes, last_row_id } }.
  const result = info => ({ success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } });
  return {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      const bound = args => ({
        first: async () => statement.get(...args) || null,
        all: async () => ({ results: statement.all(...args) }),
        run: async () => result(statement.run(...args)),
        [RUN]: () => result(statement.run(...args)),
      });
      return { ...bound([]), bind: (...args) => bound(args) };
    },
    // Like D1's batch(): every statement runs in one transaction, or none does.
    // The statements run synchronously so no other request can interleave.
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map(statement => statement[RUN]());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => sqlite.close(),
  };
}
