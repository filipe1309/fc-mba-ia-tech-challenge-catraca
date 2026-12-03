import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';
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

describe('F05 partner purchase cancellation through F03', () => {
  it('keeps a cancelled pending ticket terminal when a previously selected slow payment job resumes', async () => {
    const event = await createPartnerEvent({ capacity: 2 });
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);
    const app = createPartnerApiApp();
    const purchase = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'cancel-me@example.test', cardNumber: '4000000000000003' })
      .expect(202);
    const quickPurchase = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'refund-me@example.test', cardNumber: '4000000000000001' })
      .expect(202);
    await new Promise((resolve) => setTimeout(resolve, 2_700));
    await new PaymentWorker(new TicketingRepository(pool), { eventIdFilter: event.id }).processDueJobs(event.id);

    const job = await pool.query<{ due_at: Date }>(
      'SELECT j.due_at FROM payment_jobs j WHERE j.ticket_id = $1',
      [purchase.body.ticketId],
    );
    const dueInMs = Number(await pool.query<{ milliseconds: string }>(
      'SELECT greatest(0, extract(epoch FROM ($1::timestamptz - clock_timestamp())) * 1000)::text AS milliseconds',
      [job.rows[0]!.due_at],
    ).then((result) => result.rows[0]!.milliseconds));
    await new Promise((resolve) => setTimeout(resolve, dueInMs + 100));

    let candidateReady!: () => void;
    let resumeWorker!: () => void;
    const candidateSelected = new Promise<void>((resolve) => { candidateReady = resolve; });
    const resume = new Promise<void>((resolve) => { resumeWorker = resolve; });
    const worker = new PaymentWorker(new TicketingRepository(pool), {
      eventIdFilter: event.id,
      beforeProcessCandidate: async () => {
        candidateReady();
        await resume;
      },
    });
    const lateProcessing = worker.processDueJobs(event.id);
    await candidateSelected;

    await cancelPartnerEvent(event.id, event.organizerId);
    await expect(new TicketingService(new TicketingRepository(pool)).getEventSalesSummary(event.id))
      .resolves.toMatchObject({ availableSeats: 0 });
    resumeWorker();
    await lateProcessing;

    const ticket = await request(app)
      .get(`/api/partner/tickets/${purchase.body.ticketId}`)
      .set('X-Api-Key', partnerApiKey)
      .expect(200);
    expect(ticket.body.status).toBe('cancelled');
    const refundedTicket = await request(app)
      .get(`/api/partner/tickets/${quickPurchase.body.ticketId}`)
      .set('X-Api-Key', partnerApiKey)
      .expect(200);
    expect(refundedTicket.body.status).toBe('refunded');

    const jobState = await pool.query<{ state: string }>(
      'SELECT state FROM payment_jobs WHERE ticket_id = $1',
      [purchase.body.ticketId],
    );
    expect(jobState.rows).toEqual([{ state: 'cancelled' }]);
    await request(app).get('/api/partner/events').set('X-Api-Key', partnerApiKey).expect(200)
      .then((response) => expect(response.body.some((eventItem: { id: string }) => eventItem.id === event.id)).toBe(false));
    const purchaseAfterCancel = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'late-buyer@example.test', cardNumber: '4000000000000003' })
      .expect(404);
    expect(purchaseAfterCancel.body).toEqual({ error: 'event_not_available' });
  }, 50_000);

  it('exposes F03 payment approval and decline transitions in ticket status and availability', async () => {
    const event = await createPartnerEvent({ capacity: 2 });
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);
    const app = createPartnerApiApp();
    const approved = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'approve@example.test', cardNumber: '4000000000000001' })
      .expect(202);
    const declined = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'decline@example.test', cardNumber: '4000000000000002' })
      .expect(202);

    await new Promise((resolve) => setTimeout(resolve, 2_700));
    await new PaymentWorker(new TicketingRepository(pool), { eventIdFilter: event.id }).processDueJobs(event.id);

    const statuses = await Promise.all([approved, declined].map(async (purchase) => {
      const response = await request(app)
        .get(`/api/partner/tickets/${purchase.body.ticketId}`)
        .set('X-Api-Key', partnerApiKey)
        .expect(200);
      return response.body.status;
    }));
    expect(statuses).toEqual(['confirmed', 'declined']);
    const listing = await request(app).get('/api/partner/events').set('X-Api-Key', partnerApiKey).expect(200);
    expect(listing.body.find((eventItem: { id: string }) => eventItem.id === event.id).availableSeats).toBe(1);
  }, 10_000);
});
