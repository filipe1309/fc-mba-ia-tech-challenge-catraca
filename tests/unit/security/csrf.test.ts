import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';

const csrfFrom = (html: string) => {
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
  if (!token) throw new Error('Login form did not contain a CSRF token');
  return token;
};

beforeAll(async () => runMigrations(pool));
afterAll(async () => closePool());

describe('CSRF protection', () => {
  it('rejects form mutations without a token and accepts a token bound to its session', async () => {
    const app = createApp();
    let mutations = 0;
    app.post('/__test/mutation', (_req, res) => {
      mutations += 1;
      res.status(204).end();
    });

    const anonymous = request.agent(app);
    await anonymous.post('/__test/mutation').type('form').send({ value: 'bad' }).expect(403);
    expect(mutations).toBe(0);

    const form = await anonymous.get('/login').expect(200);
    const token = csrfFrom(form.text);
    await anonymous
      .post('/__test/mutation')
      .type('form')
      .send({ _csrf: token, value: 'ok' })
      .expect(204);
    expect(mutations).toBe(1);

    const otherSession = request.agent(app);
    await otherSession
      .post('/__test/mutation')
      .type('form')
      .send({ _csrf: token, value: 'replay' })
      .expect(403);
    expect(mutations).toBe(1);
  });
});