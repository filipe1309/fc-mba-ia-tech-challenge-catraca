import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';
import {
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

describe('F05 real F03 ticketing integration', () => {
  it('commits a shared pending ticket and default 35-second payment job before responding', async () => {
    const event = await createPartnerEvent({ capacity: 2 });
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);
    const startedAt = performance.now();
    const response = await request(createPartnerApiApp())
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'gateway-slow@example.test', cardNumber: '4000000000000003' });
    expect(response.status, response.text).toBe(202);

    expect(performance.now() - startedAt).toBeLessThan(30_000);
    const persisted = await pool.query<{
      channel: string;
      participant_user_id: string | null;
      status: string;
      job_state: string;
      payment_outcome: string;
      slow_delay: boolean;
      has_card: boolean;
    }>(
      `SELECT t.channel, t.participant_user_id, t.status, j.state AS job_state, j.outcome AS payment_outcome,
              j.due_at > t.created_at + interval '34 seconds' AS slow_delay,
              to_jsonb(t) ? 'card_number' AS has_card
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.id = $1`,
      [response.body.ticketId],
    );
    expect(persisted.rows).toEqual([{
      channel: 'partner',
      participant_user_id: null,
      status: 'pending',
      job_state: 'pending',
      payment_outcome: 'approved',
      slow_delay: true,
      has_card: false,
    }]);

    const ticketResponse = await request(createPartnerApiApp())
      .get(`/api/partner/tickets/${response.body.ticketId}`)
      .set('X-Api-Key', partnerApiKey)
      .expect(200);
    expect(ticketResponse.body).toEqual({
      ticketId: response.body.ticketId,
      code: response.body.code,
      eventId: event.id,
      status: 'pending',
      checkedIn: false,
    });
  });

  it('persists the standard gateway outcomes and quick/slow delays without awaiting settlement', async () => {
    const event = await createPartnerEvent({ capacity: 4 });
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);
    const app = createPartnerApiApp();
    const scenarios = [
      { cardNumber: '4000000000000001', outcome: 'approved', minDelayMs: 2_000, maxDelayMs: 4_000 },
      { cardNumber: '4000000000000002', outcome: 'declined', minDelayMs: 2_000, maxDelayMs: 4_000 },
      { cardNumber: '4000000000000003', outcome: 'approved', minDelayMs: 34_000, maxDelayMs: 36_500 },
      { cardNumber: '4000000000000004', outcome: 'declined', minDelayMs: 34_000, maxDelayMs: 36_500 },
    ] as const;
    const purchases = await Promise.all(scenarios.map(async (scenario, index) => {
      const response = await request(app)
        .post(`/api/partner/events/${event.id}/purchases`)
        .set('X-Api-Key', partnerApiKey)
        .send({ buyerEmail: `gateway-timing-${index}@example.test`, cardNumber: scenario.cardNumber })
        .expect(202);
      return { ticketId: response.body.ticketId as string, ...scenario };
    }));

    const persisted = await pool.query<{
      ticket_id: string;
      ticket_status: string;
      job_state: string;
      outcome: string;
      delay_ms: number;
    }>(
      `SELECT t.id AS ticket_id, t.status AS ticket_status, j.state AS job_state, j.outcome,
              round(extract(epoch FROM (j.due_at - t.created_at)) * 1000)::int AS delay_ms
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.id = ANY($1::uuid[])`,
      [purchases.map((purchase) => purchase.ticketId)],
    );
    expect(persisted.rows).toHaveLength(scenarios.length);

    const rowsByTicketId = new Map(persisted.rows.map((row) => [row.ticket_id, row]));
    for (const purchase of purchases) {
      const row = rowsByTicketId.get(purchase.ticketId);
      expect(row).toMatchObject({ ticket_status: 'pending', job_state: 'pending', outcome: purchase.outcome });
      expect(row!.delay_ms).toBeGreaterThanOrEqual(purchase.minDelayMs);
      expect(row!.delay_ms).toBeLessThan(purchase.maxDelayMs);
    }
  });

  it('reads an internally created F03 ticket through the same public projection', async () => {
    const event = await createPartnerEvent({ capacity: 2 });
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);
    const participant = await pool.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1 AND role = \'participant\'',
      ['participante@catraca.local'],
    );
    const ticketing = new TicketingService(new TicketingRepository(pool));
    const internal = await ticketing.purchaseTicket({
      eventId: event.id,
      channel: 'storefront',
      participantUserId: participant.rows[0]!.id,
      buyerEmail: 'internal-buyer@example.test',
      cardNumber: '4000000000000003',
    });

    const response = await request(createPartnerApiApp())
      .get(`/api/partner/tickets/${internal.ticketId}`)
      .set('X-Api-Key', partnerApiKey);
    expect(response.status, response.text).toBe(200);
    expect(response.body).toEqual({
      ticketId: internal.ticketId,
      code: internal.code,
      eventId: event.id,
      status: 'pending',
      checkedIn: false,
    });

    const app = createPartnerApiApp();
    const listingAfterInternal = await request(app)
      .get('/api/partner/events')
      .set('X-Api-Key', partnerApiKey)
      .expect(200);
    expect(listingAfterInternal.body.find((item: { id: string }) => item.id === event.id).availableSeats).toBe(1);

    await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'cross-channel-api@example.test', cardNumber: '4000000000000003' })
      .expect(202);
    await expect(ticketing.getEventSalesSummary(event.id)).resolves.toMatchObject({
      pending: 2,
      confirmed: 0,
      availableSeats: 0,
    });
    const listingAfterPartner = await request(app)
      .get('/api/partner/events')
      .set('X-Api-Key', partnerApiKey)
      .expect(200);
    expect(listingAfterPartner.body.find((item: { id: string }) => item.id === event.id).availableSeats).toBe(0);
    await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'cross-channel-overflow@example.test', cardNumber: '4000000000000003' })
      .expect(409);
  });

  it('counts pending and confirmed seats while releasing a declined reservation', async () => {
    const event = await createPartnerEvent({ capacity: 3 });
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);
    const app = createPartnerApiApp();
    const seats = async (): Promise<number> => {
      const response = await request(app).get('/api/partner/events').set('X-Api-Key', partnerApiKey).expect(200);
      return response.body.find((item: { id: string }) => item.id === event.id).availableSeats;
    };

    const pending = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'pending-seat@example.test', cardNumber: '4000000000000003' })
      .expect(202);
    expect(await seats()).toBe(2);

    const approved = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'confirmed-seat@example.test', cardNumber: '4000000000000001' })
      .expect(202);
    expect(await seats()).toBe(1);

    const declined = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'declined-seat@example.test', cardNumber: '4000000000000002' })
      .expect(202);
    expect(await seats()).toBe(0);

    await new Promise((resolve) => setTimeout(resolve, 2_700));
    await new PaymentWorker(new TicketingRepository(pool), { eventIdFilter: event.id }).processDueJobs(event.id);
    const statuses = await Promise.all([pending, approved, declined].map(async (purchase) => {
      const response = await request(app)
        .get(`/api/partner/tickets/${purchase.body.ticketId}`)
        .set('X-Api-Key', partnerApiKey)
        .expect(200);
      return response.body.status;
    }));
    expect(statuses).toEqual(['pending', 'confirmed', 'declined']);
    expect(await seats()).toBe(1);
  }, 15_000);

  it('keeps checkedIn independent from confirmed status after real F03 check-in', async () => {
    const event = await createPartnerEvent({ capacity: 1 });
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);
    const app = createPartnerApiApp();
    const purchase = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'check-in-state@example.test', cardNumber: '4000000000000001' })
      .expect(202);

    await new Promise((resolve) => setTimeout(resolve, 2_700));
    const ticketing = new TicketingService(new TicketingRepository(pool));
    await new PaymentWorker(new TicketingRepository(pool), { eventIdFilter: event.id }).processDueJobs(event.id);
    await expect(ticketing.checkInTicket({ eventId: event.id, code: purchase.body.code })).resolves.toMatchObject({
      result: 'Entrada liberada',
      ticket: { status: 'confirmed', checkedIn: true },
    });

    const ticket = await request(app)
      .get(`/api/partner/tickets/${purchase.body.ticketId}`)
      .set('X-Api-Key', partnerApiKey)
      .expect(200);
    expect(ticket.body).toMatchObject({ status: 'confirmed', checkedIn: true });
  }, 15_000);

  it('allows the global partner key to purchase another organizer’s published event', async () => {
    const event = await createPartnerEvent({ capacity: 1 }, 'organizador-b@catraca.local');
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);

    const response = await request(createPartnerApiApp())
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'second-organizer-buyer@example.test', cardNumber: '4000000000000003' })
      .expect(202);

    const ticket = await request(createPartnerApiApp())
      .get(`/api/partner/tickets/${response.body.ticketId}`)
      .set('X-Api-Key', partnerApiKey)
      .expect(200);
    expect(ticket.body).toMatchObject({ eventId: event.id, status: 'pending' });
  });
});
