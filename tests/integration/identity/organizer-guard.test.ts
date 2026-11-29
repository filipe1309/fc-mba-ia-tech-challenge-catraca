import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { requireAuthenticated, requireOrganizer } from '../../../src/modules/identity/auth-middleware.js';

const csrfFrom = (html: string) => {
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
  if (!token) throw new Error('Login form did not contain a CSRF token');
  return token;
};
const login = async (app: express.Express, email: string, password: string) => {
  const client = request.agent(app);
  const page = await client.get('/login').expect(200);
  await client
    .post('/login')
    .type('form')
    .send({ _csrf: csrfFrom(page.text), email, password })
    .expect(303);
  return client;
};

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
});
afterAll(async () => closePool());

describe('organizer role guard', () => {
  it('denies visitors and participants before the protected handler and allows organizers', async () => {
    const app = createApp();
    let handlerCalls = 0;
    app.get('/__test/authenticated', requireAuthenticated, (_req, res) => res.status(200).end());
    app.get('/__test/accept-header', (req, res) => res.json({ accept: req.get('Accept') ?? null }));
    app.get('/__test/organizer', requireOrganizer, (req, res) => {
      handlerCalls += 1;
      res.json({ userId: req.authPrincipal?.userId, role: req.authPrincipal?.role });
    });

    const visitor = await request(app)
      .get('/__test/organizer')
      .set('Accept', 'application/json')
      .expect(401);
    expect(visitor.text).not.toContain('organizador-a@catraca.local');
    await request(app).get('/__test/accept-header').unset('Accept').expect(200, { accept: null });
    await request(app)
      .get('/__test/authenticated')
      .unset('Accept')
      .expect(401, { error: 'unauthorized' });
    await request(app)
      .get('/__test/authenticated')
      .set('Accept', '*/*')
      .expect(401, { error: 'unauthorized' });
    await request(app)
      .get('/__test/authenticated')
      .set('Accept', 'text/html')
      .expect(303)
      .expect('Location', '/login');
    await request(app).get('/__test/authenticated').set('Accept', 'application/json').expect(401);
    expect(handlerCalls).toBe(0);

    const participant = await login(app, 'participante@catraca.local', 'CatracaParticipante!2026');
    const participantDenied = await participant
      .get('/__test/organizer')
      .set('Accept', 'application/json')
      .expect(403);
    expect(participantDenied.text).not.toContain('organizador-a@catraca.local');
    expect(handlerCalls).toBe(0);

    const organizer = await login(app, 'organizador-a@catraca.local', 'CatracaOrgA!2026');
    const allowed = await organizer.get('/__test/organizer').set('Accept', 'application/json').expect(200);
    expect(allowed.body).toMatchObject({ role: 'organizer', userId: expect.any(String) });
    expect(handlerCalls).toBe(1);
  });
});