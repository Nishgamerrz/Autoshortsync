import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
const initial = () => ({ sessions: {}, accounts: {}, jobs: [], failures: 0, lockedUntil: 0 });
// A single locked state row keeps authentication counters atomic across serverless instances.
export async function createStore({ databaseUrl, filename = 'data/suga.sqlite' } = {}) {
  let pool, db;
  if (databaseUrl) {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 3 });
    await pool.query('CREATE TABLE IF NOT EXISTS suga_state (id INT PRIMARY KEY, body JSONB NOT NULL)');
    await pool.query('INSERT INTO suga_state VALUES (1, $1) ON CONFLICT DO NOTHING', [JSON.stringify(initial())]);
  } else {
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    db = new DatabaseSync(filename);
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
    db.prepare('INSERT OR IGNORE INTO state VALUES (1, ?)').run(JSON.stringify(initial()));
  }
  let tail = Promise.resolve();
  return {
    mutate(fn) {
      const work = async () => {
        if (pool) {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            const { rows } = await client.query('SELECT body FROM suga_state WHERE id=1 FOR UPDATE');
            const state = rows[0].body, result = await fn(state);
            await client.query('UPDATE suga_state SET body=$1 WHERE id=1', [JSON.stringify(state)]);
            await client.query('COMMIT'); return result;
          } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
        }
        db.exec('BEGIN IMMEDIATE');
        try {
          const state = JSON.parse(db.prepare('SELECT body FROM state WHERE id=1').get().body);
          const result = await fn(state);
          db.prepare('UPDATE state SET body=? WHERE id=1').run(JSON.stringify(state));
          db.exec('COMMIT'); return result;
        } catch (e) { db.exec('ROLLBACK'); throw e; }
      };
      const result = tail.then(work); tail = result.catch(() => {}); return result;
    },
    async close() { if (pool) await pool.end(); else db.close(); }
  };
}
