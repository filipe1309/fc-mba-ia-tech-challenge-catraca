import { pathToFileURL } from 'node:url';
import type { Pool as PgPool } from 'pg';
import { closePool, pool } from './pool.js';
import { hashPassword } from '../modules/identity/password.js';

const demoAccounts = [
  { name: 'Organizador A', email: 'organizador-a@catraca.local', password: 'CatracaOrgA!2026', role: 'organizer' },
  { name: 'Organizador B', email: 'organizador-b@catraca.local', password: 'CatracaOrgB!2026', role: 'organizer' },
  { name: 'Participante', email: 'participante@catraca.local', password: 'CatracaParticipante!2026', role: 'participant' },
] as const;

export async function seedDemoUsers(database: PgPool = pool): Promise<void> {
  for (const account of demoAccounts) {
    const passwordHash = await hashPassword(account.password);
    await database.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO NOTHING`,
      [account.name, account.email, passwordHash, account.role],
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seedDemoUsers()
    .then(() => console.log('Demo identity seed completed (idempotent).'))
    .catch(() => {
      console.error('Demo identity seed failed.');
      process.exitCode = 1;
    })
    .finally(() => closePool());
}