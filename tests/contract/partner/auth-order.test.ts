import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';

beforeAll(async () => runMigrations(pool));
afterAll(async () => closePool());

describe('partner API key middleware ordering', () => {
  it('authenticates before parsing malformed JSON and lets valid keys reach the parser', async () => {
    const partnerRouter = express.Router();
    partnerRouter.post('/probe', (_req, res) => res.status(204).end());
    const app = createApp({ partnerRouter });
    const sendMalformed = () =>
      request(app).post('/api/partner/probe').set('Content-Type', 'application/json').send('{');

    for (const key of [undefined, 'wrong-key']) {
      const response = await sendMalformed().set('X-Api-Key', key ?? '').expect(401);
      expect(response.body).toEqual({ error: 'unauthorized' });
      expect(response.text).not.toContain('catraca-local-partner-key');
    }

    const valid = await sendMalformed()
      .set('X-Api-Key', 'catraca-local-partner-key')
      .expect(400);
    expect(valid.body.error).not.toBe('unauthorized');
  });
});