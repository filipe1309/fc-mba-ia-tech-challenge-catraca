import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Pool as PgPool } from 'pg';
import { pool } from './pool.js';

const migrationFiles = ['001_identity.sql', '002_events.sql', '003_ticketing.sql'] as const;

export async function runMigrations(database: PgPool = pool): Promise<void> {
  const client = await database.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('catraca:f01:migrations'))");
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    for (const file of migrationFiles) {
      const migrationName = file.replace('.sql', '');
      const applied = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [migrationName]);
      if (applied.rowCount !== 0) continue;
      const migration = await readFile(resolve(process.cwd(), `src/db/migrations/${file}`), 'utf8');
      await client.query(migration);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [migrationName]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runMigrations()
    .then(() => console.log('Database migrations are current.'))
    .catch(() => {
      console.error('Database migration failed.');
      process.exitCode = 1;
    })
    .finally(closePoolIfMain);
}

async function closePoolIfMain(): Promise<void> {
  await pool.end();
}