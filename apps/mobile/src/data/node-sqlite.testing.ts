import { createRequire } from 'node:module';
import type { SQLiteDatabase } from 'expo-sqlite';
import { migrateDatabase } from './database';

/**
 * A real SQLite database for the data layer's tests: Node's own `node:sqlite`, behind the
 * few `expo-sqlite` methods the app calls, migrated to the app's real schema. For tests
 * only — nothing in the app imports it.
 */

type Params = (string | number | null)[];
type Statement = { get(...params: Params): unknown; all(...params: Params): unknown[]; run(...params: Params): unknown };
export type RawDatabase = { exec(sql: string): void; prepare(sql: string): Statement };

// Loaded by Node rather than through Vite; the app has no Node typings.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (path: string) => RawDatabase };

function adapt(db: RawDatabase): SQLiteDatabase {
  const adapter = {
    async execAsync(sql: string) {
      db.exec(sql);
    },
    async getFirstAsync(sql: string, ...params: Params) {
      return db.prepare(sql).get(...params) ?? null;
    },
    async getAllAsync(sql: string, ...params: Params) {
      return db.prepare(sql).all(...params);
    },
    async runAsync(sql: string, ...params: Params) {
      db.prepare(sql).run(...params);
    },
    async withTransactionAsync(task: () => Promise<void>) {
      db.exec('BEGIN');
      try {
        await task();
        db.exec('COMMIT');
      } catch (caught) {
        db.exec('ROLLBACK');
        throw caught;
      }
    },
  };
  return adapter as unknown as SQLiteDatabase;
}

/** A fresh in-memory database at the current schema: `raw` for set-up, `db` as the app sees it. */
export async function openTestDatabase(): Promise<{ raw: RawDatabase; db: SQLiteDatabase }> {
  const raw = new DatabaseSync(':memory:');
  const db = adapt(raw);
  await migrateDatabase(db);
  return { raw, db };
}
