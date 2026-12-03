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
const payload = { buyerEmail: 'partner-buyer@example.test', cardNumber: '4000000000000003' };

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
});

afterAll(async () => {
  await cleanPartnerEvents(eventIds);
  await closePool();
});

describe('POST /api/partner/events/:eventId/purchases contract', () => {
  it('validates before event lookup and returns fixed status and fields for reservation outcomes', async () => {
    const event = await createPartnerEvent({ capacity: 1 });
    const draft = await createPartnerEvent({ capacity: 1 });
    const cancelled = await createPartnerEvent({ capacity: 1 });
    eventIds.push(event.id, draft.id, cancelled.id);
    await publishPartnerEvent(event.id, event.organizerId);
    await publishPartnerEvent(cancelled.id, cancelled.organizerId);
    await cancelPartnerEvent(cancelled.id, cancelled.organizerId);
    const app = createPartnerApiApp();
    const purchase = (eventId: string, body: object) =>
      request(app)
        .post(`/api/partner/events/${eventId}/purchases`)
        .set('X-Api-Key', partnerApiKey)
        .send(body);

    const invalidBeforeLookup = await purchase('not-an-event-id', { ...payload, unexpected: true }).expect(422);
    expect(invalidBeforeLookup.body).toEqual({ error: 'invalid_request' });

    const invalidEmail = await purchase(event.id, { ...payload, buyerEmail: 'not-an-email' }).expect(422);
    expect(invalidEmail.body).toEqual({ error: 'invalid_request' });
    const invalidCard = await purchase(event.id, { ...payload, cardNumber: '400000000000000' }).expect(422);
    expect(invalidCard.body).toEqual({ error: 'invalid_request' });
    for (const invalidBody of [
      { cardNumber: payload.cardNumber },
      { buyerEmail: payload.buyerEmail },
      { ...payload, cardNumber: '40000000000000003' },
      { ...payload, cardNumber: '400000000000000x' },
      { ...payload, buyerEmail: 5 },
    ]) {
      const response = await purchase(event.id, invalidBody).expect(422);
      expect(response.body).toEqual({ error: 'invalid_request' });
    }
    const wrongContentType = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .set('Content-Type', 'text/plain')
      .send(JSON.stringify(payload))
      .expect(422);
    expect(wrongContentType.body).toEqual({ error: 'invalid_request' });
    const emptyBody = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .set('Content-Type', 'application/json')
      .send('')
      .expect(422);
    expect(emptyBody.body).toEqual({ error: 'invalid_request' });
    const absentContentType = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send(JSON.stringify(payload))
      .unset('Content-Type')
      .expect(422);
    expect(absentContentType.body).toEqual({ error: 'invalid_request' });

    const unavailable = await purchase('00000000-0000-4000-8000-000000000001', payload).expect(404);
    expect(unavailable.body).toEqual({ error: 'event_not_available' });
    for (const eventId of [draft.id, cancelled.id]) {
      const unavailableState = await purchase(eventId, payload).expect(404);
      expect(unavailableState.body).toEqual({ error: 'event_not_available' });
    }
    for (const eventId of ['00000000-0000-4000-8000-000000000001', draft.id, cancelled.id]) {
      const invalidBeforeUnavailable = await purchase(eventId, { ...payload, cardNumber: 'invalid' }).expect(422);
      expect(invalidBeforeUnavailable.body).toEqual({ error: 'invalid_request' });
    }

    const accepted = await purchase(event.id, payload).expect(202);
    expect(Object.keys(accepted.body).sort()).toEqual(['code', 'status', 'ticketId']);
    expect(accepted.body).toMatchObject({ status: 'pending' });
    expect(accepted.body.code).toBeTruthy();

    const invalidBeforeSoldOut = await purchase(event.id, { ...payload, cardNumber: 'invalid' }).expect(422);
    expect(invalidBeforeSoldOut.body).toEqual({ error: 'invalid_request' });
    const full = await purchase(event.id, { ...payload, buyerEmail: 'second-buyer@example.test' }).expect(409);
    expect(full.body).toEqual({ error: 'sold_out' });

    const persisted = await pool.query<{ tickets: number; jobs: number; occupied: number }>(
      `SELECT count(*) FILTER (WHERE t.event_id = $1)::int AS tickets,
              count(j.id)::int AS jobs,
              count(*) FILTER (WHERE t.status IN ('pending', 'confirmed'))::int AS occupied
       FROM tickets t LEFT JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.event_id = $1`,
      [event.id],
    );
    expect(persisted.rows).toEqual([{ tickets: 1, jobs: 1, occupied: 1 }]);
  });
});
