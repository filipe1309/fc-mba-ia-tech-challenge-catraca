import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { hashPassword } from '../../../src/modules/identity/password.js';

beforeAll(async () => runMigrations(pool));
afterAll(async () => closePool());

describe('demo identity seed', () => {
  it('is idempotent and preserves pre-existing non-seed identities', async () => {
    await seedDemoUsers(pool);
    const markerEmail = `preserved-${randomUUID()}@example.test`;
    await pool.query(
      'INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4)',
      ['Existing account', markerEmail, await hashPassword('Long-Demo-Password-42!'), 'participant'],
    );

    await seedDemoUsers(pool);
    await seedDemoUsers(pool);

    const seeds = await pool.query(
      "SELECT email, role FROM users WHERE email = ANY($1::text[]) ORDER BY email",
      [[
        'organizador-a@catraca.local',
        'organizador-b@catraca.local',
        'participante@catraca.local',
      ]],
    );
    expect(seeds.rows).toEqual([
      { email: 'organizador-a@catraca.local', role: 'organizer' },
      { email: 'organizador-b@catraca.local', role: 'organizer' },
      { email: 'participante@catraca.local', role: 'participant' },
    ]);
    const preserved = await pool.query('SELECT name, role FROM users WHERE email = $1', [markerEmail]);
    expect(preserved.rows).toEqual([{ name: 'Existing account', role: 'participant' }]);
  });
});