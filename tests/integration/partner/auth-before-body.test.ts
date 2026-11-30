import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { createPartnerRouter } from '../../../src/modules/partner/partner.router.js';

const validKey = 'catraca-local-partner-key';

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
});

afterAll(async () => closePool());

function createPartnerApp(): express.Express {
  const app = express();
  app.use('/api/partner', createPartnerRouter({ database: pool, apiKey: validKey }));
  return app;
}

describe('partner API authentication before body parsing', () => {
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
});