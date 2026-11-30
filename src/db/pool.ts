import { Pool } from 'pg';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL must be configured before opening the database pool.');
}

export const pool = new Pool({ connectionString: databaseUrl });

pool.on('error', () => {
  console.error('Unexpected PostgreSQL pool error.');
});

export async function closePool(): Promise<void> {
  await pool.end();
}