import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { requireAuthenticated } from '../../../src/modules/identity/auth-middleware.js';
import { verifyPassword } from '../../../src/modules/identity/password.js';

const emailForTest = () => `signup-${randomUUID()}@example.test`;
const csrfFrom = (html: string) => {
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
  if (!token) throw new Error('Signup form did not contain a CSRF token');
  return token;
};

beforeAll(async () => runMigrations(pool));
afterAll(async () => closePool());

describe('public signup', () => {
  it('normalizes email and always stores a participant, ignoring forged organizer fields', async () => {
    const app = createApp();
    app.get('/__test/principal', requireAuthenticated, (req, res) => {
      res.json({ userId: req.authPrincipal?.userId, role: req.authPrincipal?.role });
    });
    const client = request.agent(app);
    const email = emailForTest();
    const password = 'Long-Demo-Password-42!';
    const form = await client.get('/signup').expect(200);

    await client
      .post('/signup')
      .type('form')
      .send({
        _csrf: csrfFrom(form.text),
        name: ' New Participant ',
        email: `  ${email.toUpperCase()}  `,
        password,
        role: 'organizer',
        organizerId: '00000000-0000-0000-0000-000000000001',
      })
      .expect(303);

    const result = await pool.query(
      'SELECT id, name, email, password_hash, role FROM users WHERE email = $1',
      [email],
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ name: 'New Participant', email, role: 'participant' });
    expect(result.rows[0].password_hash).not.toBe(password);
    expect(await verifyPassword(password, result.rows[0].password_hash)).toBe(true);
    await client.get('/__test/principal').set('Accept', 'application/json').expect(200, {
      userId: result.rows[0].id,
      role: 'participant',
    });
  });

  it('returns a generic conflict for a duplicate normalized email', async () => {
    const app = createApp();
    const email = emailForTest();
    const first = request.agent(app);
    const firstForm = await first.get('/signup').expect(200);
    await first
      .post('/signup')
      .type('form')
      .send({ _csrf: csrfFrom(firstForm.text), name: 'First', email, password: 'Long-Demo-Password-42!' })
      .expect(303);

    const second = request.agent(app);
    const secondForm = await second.get('/signup').expect(200);
    const duplicate = await second
      .post('/signup')
      .type('form')
      .send({ _csrf: csrfFrom(secondForm.text), name: 'Second', email: email.toUpperCase(), password: 'Long-Demo-Password-42!' })
      .expect(409);

    expect(duplicate.text).not.toContain(email);
    const count = await pool.query('SELECT count(*)::int AS count FROM users WHERE email = $1', [email]);
    expect(count.rows[0].count).toBe(1);
  });
});