import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { createEventsRouter } from '../../../src/modules/events/events.routes.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { csrfProtection } from '../../../src/modules/identity/csrf.js';
import { createIdentityRouter } from '../../../src/modules/identity/routes.js';
import { createSessionMiddleware } from '../../../src/modules/identity/session-store.js';
import { createOrganizerRouter } from '../../../src/modules/organizer/organizer.routes.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';

let organizerId: string;
let participantId: string;
let eventId: string;
let app: express.Express;

const csrfFrom = (html: string) => {
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
  if (!token) throw new Error('Management form did not contain a CSRF token');
  return token;
};

async function login() {
  const client = request.agent(app);
  const page = await client.get('/login').expect(200);
  await client.post('/login').type('form').send({
    _csrf: csrfFrom(page.text),
    email: 'organizador-a@catraca.local',
    password: 'CatracaOrgA!2026',
  }).expect(303);
  return client;
}

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
  const users = await pool.query<{ id: string; email: string }>(
    'SELECT id, email FROM users WHERE email = ANY($1::text[])',
    [['organizador-a@catraca.local', 'participante@catraca.local']],
  );
  organizerId = users.rows.find((user) => user.email === 'organizador-a@catraca.local')!.id;
  participantId = users.rows.find((user) => user.email === 'participante@catraca.local')!.id;
  const events = new EventsService(new EventsRepository(pool));
  const actor = { id: organizerId, role: 'organizer' as const };
  const draft = await events.createDraft(actor, {
    name: `F06-edit-${Date.now()}`,
    startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    venue: 'Editing Hall',
    capacity: 4,
    priceCents: 10_000,
  });
  await events.publish(actor, draft.id);
  eventId = draft.id;

  app = express();
  app.use(createSessionMiddleware(pool, 'f06-edit-test-session-secret', false));
  app.use(express.urlencoded({ extended: false }));
  app.use(csrfProtection);
  app.use(createIdentityRouter(pool, false));
  app.use('/organizer', createOrganizerRouter(pool));
  app.use(createEventsRouter(pool));
});

afterAll(async () => {
  if (eventId) {
    await pool.query('DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = $1)', [eventId]);
    await pool.query('DELETE FROM tickets WHERE event_id = $1', [eventId]);
    await pool.query('DELETE FROM events WHERE id = $1', [eventId]);
  }
  await closePool();
});

describe('F06 organizer event editing', () => {
  it('validates edits, counts pending occupancy, delegates to F03, and preserves historical prices across both channels', async () => {
    const repository = new TicketingRepository(pool);
    const ticketing = new TicketingService(repository, {
      schedulePayment: (cardNumber) => ({
        outcome: 'approved',
        delayMs: cardNumber.endsWith('0004') ? 35_000 : 0,
      }),
    });
    const worker = new PaymentWorker(repository);
    const organizer = await login();
    const management = await organizer.get(`/organizer/events/${eventId}`).expect(200);
    const token = csrfFrom(management.text);

    const oldConfirmed = await ticketing.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: `f06-old-confirmed-${Date.now()}@example.test`,
      cardNumber: '4111111111110001',
    });
    await worker.processDueJobs(eventId);
    const oldPending = await ticketing.purchaseTicket({
      eventId,
      channel: 'partner',
      buyerEmail: `f06-old-pending-${Date.now()}@example.test`,
      cardNumber: '4111111111110004',
    });
    const originalEvent = await pool.query(
      `SELECT name, starts_at::text AS starts_at, venue, capacity, price_cents, status
       FROM events WHERE id = $1`,
      [eventId],
    );
    const originalPublicEvent = await request(app).get(`/events/${eventId}`).expect(200);
    const expectEventUnchanged = async () => {
      const current = await pool.query(
        `SELECT name, starts_at::text AS starts_at, venue, capacity, price_cents, status
         FROM events WHERE id = $1`,
        [eventId],
      );
      expect(current.rows).toEqual(originalEvent.rows);
      const currentPublicEvent = await request(app).get(`/events/${eventId}`).expect(200);
      expect(currentPublicEvent.text).toBe(originalPublicEvent.text);
    };

    const form = {
      _csrf: token,
      name: 'F06 edited event',
      startsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      venue: 'Edited Hall',
      capacity: '1',
      price: '150.00',
    };
    await organizer.post(`/organizer/events/${eventId}/edit`).type('form').send(form).expect(409);
    await expectEventUnchanged();

    for (const invalid of [
      { ...form, startsAt: new Date(Date.now() - 1_000).toISOString(), capacity: '4' },
      { ...form, capacity: '0' },
      { ...form, capacity: '4.5' },
      { ...form, capacity: '4', price: '0.00' },
      { ...form, capacity: '4', price: '-1.00' },
    ]) {
      await organizer.post(`/organizer/events/${eventId}/edit`).type('form').send(invalid).expect(422);
      await expectEventUnchanged();
    }

    await organizer.post(`/organizer/events/${eventId}/edit`).type('form').send({ ...form, capacity: '6' }).expect(303);
    expect((await ticketing.getTicket(oldConfirmed.ticketId)).pricePaidCents).toBe(10_000);
    expect((await ticketing.getTicket(oldPending.ticketId)).pricePaidCents).toBe(10_000);

    const laterStorefront = await ticketing.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: `f06-new-storefront-${Date.now()}@example.test`,
      cardNumber: '4111111111110001',
    });
    const laterPartner = await ticketing.purchaseTicket({
      eventId,
      channel: 'partner',
      buyerEmail: `f06-new-partner-${Date.now()}@example.test`,
      cardNumber: '4111111111110001',
    });
    await worker.processDueJobs(eventId);
    expect((await ticketing.getTicket(laterStorefront.ticketId)).pricePaidCents).toBe(15_000);
    expect((await ticketing.getTicket(laterPartner.ticketId)).pricePaidCents).toBe(15_000);
  });
});
