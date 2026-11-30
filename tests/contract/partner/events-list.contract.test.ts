import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import {
  cancelPartnerEvent,
  cleanPartnerEvents,
  createPartnerApiApp,
  createPartnerEvent,
  partnerApiKey,
  publishPartnerEvent,
} from '../../fixtures/partner-api.fixtures.js';

const eventIds: string[] = [];

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
});

afterAll(async () => {
  await cleanPartnerEvents(eventIds);
  await closePool();
});

describe('GET /api/partner/events contract', () => {
  it('lists only published non-cancelled events from every organizer, including past events', async () => {
    const now = Date.now();
    const draft = await createPartnerEvent({ capacity: 4 });
    const published = await createPartnerEvent(
      { capacity: 2, startsAt: new Date(now - 86_400_000).toISOString() },
      'organizador-a@catraca.local',
      () => new Date(now - 172_800_000),
    );
    const otherOrganizer = await createPartnerEvent({ capacity: 3 }, 'organizador-b@catraca.local');
    const cancelled = await createPartnerEvent({ capacity: 1 });
    eventIds.push(draft.id, published.id, otherOrganizer.id, cancelled.id);

    await publishPartnerEvent(published.id, published.organizerId);
    await publishPartnerEvent(otherOrganizer.id, otherOrganizer.organizerId);
    await publishPartnerEvent(cancelled.id, cancelled.organizerId);
    await cancelPartnerEvent(cancelled.id, cancelled.organizerId);

    const response = await request(createPartnerApiApp())
      .get('/api/partner/events')
      .set('X-Api-Key', partnerApiKey)
      .expect(200);

    expect(response.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: published.id, availableSeats: 2 }),
      expect.objectContaining({ id: otherOrganizer.id, availableSeats: 3 }),
    ]));
    expect(response.body.some((event: { id: string }) => event.id === draft.id)).toBe(false);
    expect(response.body.some((event: { id: string }) => event.id === cancelled.id)).toBe(false);
    for (const event of response.body as Array<Record<string, unknown>>) {
      expect(Object.keys(event).sort()).toEqual(['availableSeats', 'id', 'name', 'priceCents', 'startsAt']);
      expect(event.startsAt).toMatch(/Z$/);
    }
    expect(response.body.findIndex((event: { id: string }) => event.id === published.id)).toBeLessThan(
      response.body.findIndex((event: { id: string }) => event.id === otherOrganizer.id),
    );
  });
});
