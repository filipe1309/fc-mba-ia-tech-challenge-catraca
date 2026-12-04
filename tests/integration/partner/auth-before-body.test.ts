import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/app.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { createPartnerRouter } from '../../../src/modules/partner/partner.router.js';
import { cleanPartnerEvents, createPartnerEvent, publishPartnerEvent } from '../../fixtures/partner-api.fixtures.js';

const validKey = 'catraca-local-partner-key';
const eventIds: string[] = [];

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
});

afterAll(async () => {
  await cleanPartnerEvents(eventIds);
  await closePool();
});

function createPartnerApp(): express.Express {
  const app = express();
  app.use('/api/partner', createPartnerRouter({ database: pool, apiKey: validKey }));
  return app;
}

describe('partner API authentication before body parsing', () => {
  it('does not write API keys, card numbers, or buyer emails to console logs on auth failures', async () => {
    const app = createPartnerApp();
    const privateKey = 'f05-private-key-do-not-log';
    const privateEmail = 'private-buyer-do-not-log@example.test';
    const privateCard = '4111111111111111';
    const consoleSpies = [
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'info').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
    ];

    try {
      const responses = await Promise.all([
        request(app).get('/api/partner/events').set('X-Api-Key', privateKey),
        request(app)
          .post('/api/partner/events/00000000-0000-4000-8000-000000000001/purchases')
          .set('X-Api-Key', privateKey)
          .send({ buyerEmail: privateEmail, cardNumber: privateCard }),
        request(app)
          .get('/api/partner/tickets/00000000-0000-4000-8000-000000000001')
          .set('X-Api-Key', privateKey),
      ]);
      for (const response of responses) {
        expect(response.status).toBe(401);
        expect(response.body).toEqual({ error: 'unauthorized' });
      }

      const logOutput = consoleSpies.flatMap((spy) => spy.mock.calls.flat().map(String)).join('\n');
      expect(logOutput).not.toContain(privateKey);
      expect(logOutput).not.toContain(privateEmail);
      expect(logOutput).not.toContain(privateCard);
    } finally {
      for (const spy of consoleSpies) spy.mockRestore();
    }
  });

  it('rejects empty and invalid keys on every route, including an existing ticket lookup', async () => {
    const event = await createPartnerEvent({ capacity: 2 });
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);
    const app = createPartnerApp();
    const purchase = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', validKey)
      .send({ buyerEmail: 'auth-evidence@example.test', cardNumber: '4000000000000003' })
      .expect(202);

    for (const key of ['', 'invalid']) {
      const responses = await Promise.all([
        request(app).get('/api/partner/events').set('X-Api-Key', key),
        request(app)
          .post(`/api/partner/events/${event.id}/purchases`)
          .set('X-Api-Key', key)
          .send({ buyerEmail: 'must-not-purchase@example.test', cardNumber: '4000000000000001' }),
        request(app)
          .post(`/api/partner/events/${event.id}/purchases`)
          .set('X-Api-Key', key)
          .set('Content-Type', 'application/json')
          .send('{'),
        request(app).get(`/api/partner/tickets/${purchase.body.ticketId}`).set('X-Api-Key', key),
      ]);

      for (const response of responses) {
        expect(response.status).toBe(401);
        expect(response.body).toEqual({ error: 'unauthorized' });
      }
    }
  });

  it('rejects unauthenticated requests on every route before parsing malformed JSON', async () => {
    const app = createPartnerApp();
    const responses = await Promise.all([
      request(app).get('/api/partner/events'),
      request(app)
        .post('/api/partner/events/00000000-0000-4000-8000-000000000001/purchases')
        .set('Content-Type', 'application/json')
        .send('{'),
      request(app).get('/api/partner/tickets/00000000-0000-4000-8000-000000000001'),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: 'unauthorized' });
    }
  });

  it('returns the same unauthorized response for empty and incorrect keys with malformed JSON', async () => {
    const app = createPartnerApp();

    for (const key of ['', 'invalid']) {
      const response = await request(app)
        .post('/api/partner/events/00000000-0000-4000-8000-000000000001/purchases')
        .set('X-Api-Key', key)
        .set('Content-Type', 'application/json')
        .send('{');

      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: 'unauthorized' });
    }
  });

  it('maps malformed authenticated JSON to the fixed invalid-request response', async () => {
    const response = await request(createPartnerApp())
      .post('/api/partner/events/00000000-0000-4000-8000-000000000001/purchases')
      .set('X-Api-Key', validKey)
      .set('Content-Type', 'application/json')
      .send('{');

    expect(response.status).toBe(422);
    expect(response.body).toEqual({ error: 'invalid_request' });
  });

  it('mounts the real partner router in createApp and preserves auth-before-parse behavior', async () => {
    const app = createApp({
      config: {
        databaseUrl: process.env.DATABASE_URL ?? 'postgres://catraca:catraca@localhost:5432/catraca',
        sessionSecret: 'test-session-secret-that-is-at-least-thirty-two-characters',
        partnerApiKey: validKey,
        nodeEnv: 'test',
        port: 3000,
        host: '127.0.0.1',
        cookieSecure: false,
        trustProxy: false,
      },
      database: pool,
    });
    const endpoint = '/api/partner/events/00000000-0000-4000-8000-000000000001/purchases';

    const unauthenticatedMalformed = await request(app)
      .post(endpoint)
      .set('Content-Type', 'application/json')
      .send('{');
    expect(unauthenticatedMalformed.status).toBe(401);
    expect(unauthenticatedMalformed.body).toEqual({ error: 'unauthorized' });

    const authenticatedMalformed = await request(app)
      .post(endpoint)
      .set('X-Api-Key', validKey)
      .set('Content-Type', 'application/json')
      .send('{');
    expect(authenticatedMalformed.status).toBe(422);
    expect(authenticatedMalformed.body).toEqual({ error: 'invalid_request' });

    const authenticatedList = await request(app).get('/api/partner/events').set('X-Api-Key', validKey);
    expect(authenticatedList.status).toBe(200);
    expect(Array.isArray(authenticatedList.body)).toBe(true);
  });
});