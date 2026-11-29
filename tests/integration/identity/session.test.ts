import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { requireAuthenticated } from '../../../src/modules/identity/auth-middleware.js';

const csrfFrom = (html: string) => {
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
  if (!token) throw new Error('Login form did not contain a CSRF token');
  return token;
};
const cookieFrom = (response: request.Response) => {
  const cookie = response.headers['set-cookie']?.[0]?.split(';')[0];
  if (!cookie) throw new Error('Expected a session cookie');
  return cookie;
};
const sessionIdFrom = (cookie: string) => {
  const value = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
  return value.slice(2).split('.')[0];
};
const addPrincipalProbe = (app: express.Express) => {
  app.get('/__test/principal', requireAuthenticated, (req, res) => {
    res.json({ userId: req.authPrincipal?.userId, role: req.authPrincipal?.role });
  });
};

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
});
afterAll(async () => closePool());

describe('PostgreSQL-backed authentication sessions', () => {
  it('does not create an anonymous session on a public page without a form', async () => {
    const app = createApp();
    const response = await request(app).get('/').set('Accept', 'text/html').expect(200);

    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('rotates the session id at login and survives application recreation', async () => {
    const firstApp = createApp();
    addPrincipalProbe(firstApp);
    const client = request.agent(firstApp);
    const loginPage = await client.get('/login').expect(200);
    const anonymousCookie = cookieFrom(loginPage);
    const token = csrfFrom(loginPage.text);
    const loginResponse = await client
      .post('/login')
      .type('form')
      .send({ _csrf: token, email: 'participante@catraca.local', password: 'CatracaParticipante!2026' })
      .expect(303);
    const authenticatedCookie = cookieFrom(loginResponse);

    expect(sessionIdFrom(authenticatedCookie)).not.toBe(sessionIdFrom(anonymousCookie));
    const sessionRow = await pool.query('SELECT sid FROM sessions WHERE sid = $1', [sessionIdFrom(authenticatedCookie)]);
    expect(sessionRow.rows).toHaveLength(1);

    const restartedApp = createApp();
    addPrincipalProbe(restartedApp);
    const restored = await request(restartedApp)
      .get('/__test/principal')
      .set('Cookie', authenticatedCookie)
      .set('Accept', 'application/json')
      .expect(200);
    expect(restored.body).toMatchObject({ userId: expect.any(String), role: 'participant' });
  });

  it('uses generic invalid-credential errors and destroys sessions on POST logout', async () => {
    const app = createApp();
    addPrincipalProbe(app);
    const client = request.agent(app);
    const loginPage = await client.get('/login').expect(200);
    const token = csrfFrom(loginPage.text);

    const denied = await client
      .post('/login')
      .type('form')
      .send({ _csrf: token, email: 'missing@catraca.local', password: 'wrong-password-42!' })
      .expect(401);
    expect(denied.text).not.toContain('missing@catraca.local');
    const retryToken = csrfFrom(denied.text);

    const login = await client
      .post('/login')
      .type('form')
      .send({ _csrf: retryToken, email: 'participante@catraca.local', password: 'CatracaParticipante!2026' })
      .expect(303);
    const cookie = cookieFrom(login);
    const sessionId = sessionIdFrom(cookie);
    const authenticatedPage = await client.get('/login').expect(200);
    await client.post('/logout').type('form').send({ _csrf: csrfFrom(authenticatedPage.text) }).expect(303);

    const removed = await pool.query('SELECT sid FROM sessions WHERE sid = $1', [sessionId]);
    expect(removed.rows).toHaveLength(0);
    await request(app)
      .get('/__test/principal')
      .set('Cookie', cookie)
      .set('Accept', 'application/json')
      .expect(401);
    await request(app).get('/logout').expect(404);
  });
});