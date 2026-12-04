import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
  it('keeps an event listed after the shared application clock advances past its start (C-14)', async () => {
    const now = Date.now();
    const startsAt = new Date(now + 86_400_000).toISOString();
    // Only Date is virtualized: PostgreSQL and HTTP timers remain real.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(now);
      const event = await createPartnerEvent({ startsAt, capacity: 2 });
      eventIds.push(event.id);
      await publishPartnerEvent(event.id, event.organizerId);
      const app = createPartnerApiApp();
      const before = await request(app).get('/api/partner/events').set('X-Api-Key', partnerApiKey).expect(200);
      const expected = before.body.find((item: { id: string }) => item.id === event.id);
      expect(expected).toMatchObject({ id: event.id, startsAt, availableSeats: 2 });

      vi.setSystemTime(now + 172_800_000);
      const after = await request(app).get('/api/partner/events').set('X-Api-Key', partnerApiKey).expect(200);
      expect(after.body.find((item: { id: string }) => item.id === event.id)).toEqual(expected);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists only published non-cancelled events from every organizer, including past events', async () => {
    const now = Date.now();
    const listedName = 'F05 exact listing values';
    const listedStartsAt = new Date(now - 86_400_000).toISOString();
    const draft = await createPartnerEvent({ capacity: 4 });
    const published = await createPartnerEvent(
      { name: listedName, capacity: 2, priceCents: 7_345, startsAt: listedStartsAt },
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
      { id: published.id, name: listedName, startsAt: listedStartsAt, priceCents: 7_345, availableSeats: 2 },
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

  it('keeps a sold-out published event listed with exactly zero available seats', async () => {
    const event = await createPartnerEvent({ capacity: 1 });
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);
    await request(createPartnerApiApp())
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'sold-out-listing@example.test', cardNumber: '4000000000000003' })
      .expect(202);

    const response = await request(createPartnerApiApp())
      .get('/api/partner/events')
      .set('X-Api-Key', partnerApiKey)
      .expect(200);
    const listed = response.body.find((item: { id: string }) => item.id === event.id);

    expect(listed).toEqual({
      id: event.id,
      name: expect.any(String),
      startsAt: expect.stringMatching(/Z$/),
      priceCents: 2_500,
      availableSeats: 0,
    });
  });
});
