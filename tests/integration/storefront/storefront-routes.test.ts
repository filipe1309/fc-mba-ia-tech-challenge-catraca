import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { createApp as createProductApp } from '../../../src/app.js';
import { createSessionMiddleware } from '../../../src/modules/identity/session-store.js';
import { csrfProtection } from '../../../src/modules/identity/csrf.js';
import { createIdentityRouter } from '../../../src/modules/identity/routes.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';
import { createStorefrontRouter } from '../../../src/modules/storefront/routes.js';

const csrfFrom = (html: string): string => {
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
  if (!token) throw new Error('Expected a CSRF token in the form');
  return token;
};

let organizerId: string;
let participantId: string;
let paymentWorker: PaymentWorker;
const eventIds: string[] = [];

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
  const result = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1 AND role = \'organizer\'',
    ['organizador-a@catraca.local'],
  );
  organizerId = result.rows[0]!.id;
  const participant = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1 AND role = \'participant\'',
    ['participante@catraca.local'],
  );
  participantId = participant.rows[0]!.id;
  paymentWorker = new PaymentWorker(new TicketingRepository(pool));
  paymentWorker.start();
});

afterAll(async () => {
  await paymentWorker?.stop();
  if (eventIds.length > 0) {
    await pool.query(
      'DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = ANY($1::uuid[]))',
      [eventIds],
    );
    await pool.query('DELETE FROM tickets WHERE event_id = ANY($1::uuid[])', [eventIds]);
    await pool.query('DELETE FROM events WHERE id = ANY($1::uuid[])', [eventIds]);
  }
  await closePool();
});

function createApp(): express.Express {
  const app = express();
  app.use(createSessionMiddleware(pool, 'f04-integration-test-session-secret-32-chars', false));
  app.use(express.urlencoded({ extended: false }));
  app.use(csrfProtection);
  app.use(createStorefrontRouter({ database: pool, ticketingService: new TicketingService(new TicketingRepository(pool)) }));
  app.use(createIdentityRouter(pool, false));
  return app;
}

async function createEvent(capacity: number, publish = true): Promise<string> {
  const events = new EventsService(new EventsRepository(pool));
  const actor = { id: organizerId, role: 'organizer' as const };
  const event = await events.createDraft(actor, {
    name: `F04-storefront-${randomUUID()}`,
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    venue: 'Storefront Hall',
    capacity,
    priceCents: 2_599,
  });
  eventIds.push(event.id);
  if (publish) await events.publish(actor, event.id);
  return event.id;
}

async function loginParticipant(app: express.Express) {
  return loginParticipantAs(app, 'participante@catraca.local', 'CatracaParticipante!2026');
}

async function loginParticipantAs(app: express.Express, email: string, password: string) {
  const client = request.agent(app);
  const page = await client.get('/login').expect(200);
  await client
    .post('/login')
    .type('form')
    .send({
      _csrf: csrfFrom(page.text),
      email,
      password,
    })
    .expect(303);
  return client;
}

describe('F04 storefront routes with F01, F02, and F03 providers', () => {
  it('is mounted in the production application composition', async () => {
    const app = createProductApp();
    const eventId = await createEvent(2);
    const event = await pool.query<{ name: string }>('SELECT name FROM events WHERE id = $1', [eventId]);

    const catalog = await request(app).get('/').set('Accept', 'text/html').expect(200);
    expect(catalog.text).toContain(event.rows[0]!.name);
    await request(app).get(`/events/${eventId}/purchases/new`).set('Accept', 'text/html')
      .expect(303).expect('Location', '/login');
  });

  it('delegates public participant registration through F01 without allowing role elevation', async () => {
    const app = createApp();
    const client = request.agent(app);
    const form = await client.get('/participants/new').expect(200);
    expect(form.text).toContain('action="/participants"');
    const csrfToken = csrfFrom(form.text);
    const email = `f04-${randomUUID()}@example.test`;

    const invalidEmail = `f04-invalid-${randomUUID()}@example.test`;
    await client.post('/participants').type('form').send({
      _csrf: csrfToken,
      name: 'F04 Invalid Participant',
      email: invalidEmail,
      password: 'short',
    }).expect(422);
    const invalidRegistration = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM users WHERE email = $1',
      [invalidEmail],
    );
    expect(invalidRegistration.rows).toEqual([{ count: 0 }]);

    await client
      .post('/participants')
      .type('form')
      .send({ name: 'F04 New Participant', email, password: 'CatracaNewUser!2026', role: 'organizer' })
      .expect(403);
    await client
      .post('/participants')
      .type('form')
      .send({ _csrf: csrfToken, name: 'F04 New Participant', email, password: 'CatracaNewUser!2026', role: 'organizer' })
      .expect(303);

    const created = await pool.query<{ role: string }>(
      'SELECT role FROM users WHERE email = $1',
      [email],
    );
    expect(created.rows).toEqual([{ role: 'participant' }]);
  });

  it('shows only published events and reflects a real F02 publication on the next request', async () => {
    const app = createApp();
    const draftId = await createEvent(2, false);
    const draft = await pool.query<{ name: string }>('SELECT name FROM events WHERE id = $1', [draftId]);

    const before = await request(app).get('/').set('Accept', 'text/html').expect(200);
    expect(before.text).not.toContain(draft.rows[0]!.name);

    const events = new EventsService(new EventsRepository(pool));
    await events.publish({ id: organizerId, role: 'organizer' }, draftId);
    const after = await request(app).get('/').set('Accept', 'text/html').expect(200);
    expect(after.text).toContain(draft.rows[0]!.name);
    expect(after.text).toContain('Storefront Hall');
    expect(after.text).toContain('25.99');
  });

  it('rejects malformed cards before F03 and lists only the signed-in participant storefront tickets', async () => {
    const app = createApp();
    const eventId = await createEvent(3);
    const buyer = await loginParticipant(app);
    const form = await buyer.get('/events/' + eventId + '/purchases/new').expect(200);
    for (const cardNumber of ['123', '123456789012345', '12345678901234567', '123456789012345x', '1234 5678 9012 3456']) {
      const invalid = await buyer
        .post(`/events/${eventId}/purchases`)
        .type('form')
        .send({ _csrf: csrfFrom(form.text), cardNumber })
        .expect(422);
      expect(invalid.text).toContain('Enter a valid 16-digit card number.');
      expect(invalid.text).not.toContain(cardNumber);
    }

    const beforePurchase = await pool.query<{ tickets: number; jobs: number }>(
      `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = $1) AS tickets,
              (SELECT count(*)::int FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id WHERE t.event_id = $1) AS jobs`,
      [eventId],
    );
    expect(beforePurchase.rows).toEqual([{ tickets: 0, jobs: 0 }]);

    const purchase = await buyer
      .post(`/events/${eventId}/purchases`)
      .type('form')
      .send({ _csrf: csrfFrom(form.text), cardNumber: '1111111111110001' })
      .expect(303);
    expect(purchase.headers.location).toMatch(/^\/purchases\/[0-9a-f-]+$/);

    const ticketId = purchase.headers.location.split('/').at(-1);
    const stored = await pool.query<{ participant_user_id: string; status: string; code: string }>(
      'SELECT participant_user_id, status, code FROM tickets WHERE id = $1',
      [ticketId],
    );
    expect(stored.rows[0]).toMatchObject({ participant_user_id: participantId, status: 'pending' });

    const participantEmail = 'participante@catraca.local';
    const partnerPurchase = await new TicketingService(new TicketingRepository(pool)).purchaseTicket({
      eventId,
      channel: 'partner',
      buyerEmail: participantEmail,
      cardNumber: '1111111111110001',
    });
    expect(partnerPurchase.ticketId).not.toBe(ticketId);
    const partnerTicket = await pool.query<{ code: string }>('SELECT code FROM tickets WHERE id = $1', [partnerPurchase.ticketId]);

    const secondParticipantEmail = `f04-second-${randomUUID()}@example.test`;
    const secondParticipant = request.agent(app);
    const signup = await secondParticipant.get('/signup').expect(200);
    await secondParticipant.post('/signup').type('form').send({
      _csrf: csrfFrom(signup.text),
      name: 'F04 Second Participant',
      email: secondParticipantEmail,
      password: 'F04SecondParticipant!2026',
    }).expect(303);
    const secondForm = await secondParticipant.get(`/events/${eventId}/purchases/new`).expect(200);
    const secondPurchase = await secondParticipant.post(`/events/${eventId}/purchases`).type('form').send({
      _csrf: csrfFrom(secondForm.text),
      cardNumber: '1111111111110001',
    }).expect(303);
    const secondTicketId = secondPurchase.headers.location.split('/').at(-1);
    const secondTicket = await pool.query<{ code: string }>('SELECT code FROM tickets WHERE id = $1', [secondTicketId]);

    const tickets = await buyer.get('/my/tickets').expect(200);
    expect(tickets.text).toContain(stored.rows[0]!.code);
    expect(tickets.text).not.toContain(partnerTicket.rows[0]!.code);
    expect(tickets.text).not.toContain(secondTicket.rows[0]!.code);
    expect(tickets.text).toContain('pendente');
  });

  it('requires participant authentication and reports the exact sold-out message', async () => {
    const app = createApp();
    const eventId = await createEvent(1);
    const anonymous = request.agent(app);
    const loginPage = await anonymous.get('/login').expect(200);
    await anonymous
      .post(`/events/${eventId}/purchases`)
      .set('Accept', 'text/html')
      .type('form')
      .send({ _csrf: csrfFrom(loginPage.text), cardNumber: '1111111111110001' })
      .expect(303)
      .expect('Location', '/login');
    await request(app).get('/my/tickets').set('Accept', 'text/html').expect(303).expect('Location', '/login');
    const anonymousPurchases = await pool.query<{ tickets: number; jobs: number }>(
      `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = $1) AS tickets,
              (SELECT count(*)::int FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id WHERE t.event_id = $1) AS jobs`,
      [eventId],
    );
    expect(anonymousPurchases.rows).toEqual([{ tickets: 0, jobs: 0 }]);

    const buyer = await loginParticipant(app);
    const form = await buyer.get(`/events/${eventId}/purchases/new`).expect(200);
    await buyer
      .post(`/events/${eventId}/purchases`)
      .type('form')
      .send({ _csrf: csrfFrom(form.text), cardNumber: '1111111111110001' })
      .expect(303);

    const storefront = await buyer.get('/').expect(200);
    expect(storefront.text).toContain('Ingressos esgotados');
    const soldOut = await buyer
      .post(`/events/${eventId}/purchases`)
      .type('form')
      .send({ _csrf: csrfFrom(form.text), cardNumber: '1111111111110001' })
      .expect(409);
    expect(soldOut.text).toContain('Ingressos esgotados');
  });

  it('creates only one ticket and job when two sessions compete for the last place', async () => {
    const app = createApp();
    for (let round = 0; round < 2; round += 1) {
      const eventId = await createEvent(1);
      const [firstBuyer, secondBuyer] = await Promise.all([loginParticipant(app), loginParticipant(app)]);
      const [firstForm, secondForm] = await Promise.all([
        firstBuyer.get(`/events/${eventId}/purchases/new`),
        secondBuyer.get(`/events/${eventId}/purchases/new`),
      ]);
      expect(firstForm.status).toBe(200);
      expect(secondForm.status).toBe(200);

      const results = await Promise.all([
        firstBuyer.post(`/events/${eventId}/purchases`).type('form').send({
          _csrf: csrfFrom(firstForm.text),
          cardNumber: '1111111111110001',
        }),
        secondBuyer.post(`/events/${eventId}/purchases`).type('form').send({
          _csrf: csrfFrom(secondForm.text),
          cardNumber: '1111111111110001',
        }),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([303, 409]);
      expect(results.find((result) => result.status === 409)?.text).toContain('Ingressos esgotados');

      const counts = await pool.query<{ tickets: number; jobs: number; occupied: number }>(
        `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = $1) AS tickets,
                (SELECT count(*)::int FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id WHERE t.event_id = $1) AS jobs,
                (SELECT count(*)::int FROM tickets WHERE event_id = $1 AND status IN ('pending', 'confirmed')) AS occupied`,
        [eventId],
      );
      expect(counts.rows).toEqual([{ tickets: 1, jobs: 1, occupied: 1 }]);
    }
  });

  it('releases the place after a real 0002 decline and accepts a subsequent 0001 purchase', async () => {
    const app = createApp();
    const eventId = await createEvent(1);
    const buyer = await loginParticipant(app);
    const declineForm = await buyer.get(`/events/${eventId}/purchases/new`).expect(200);
    const declinedPurchase = await buyer
      .post(`/events/${eventId}/purchases`)
      .type('form')
      .send({ _csrf: csrfFrom(declineForm.text), cardNumber: '1111111111110002' })
      .expect(303);
    const declineUrl = declinedPurchase.headers.location;
    const pending = await buyer.get(declineUrl).expect(200);
    expect(pending.text).toContain('pendente');
    expect((await buyer.get('/')).text).toContain('Ingressos esgotados');

    await new Promise((resolve) => setTimeout(resolve, 2_800));
    const declined = await buyer.get(declineUrl).expect(200);
    expect(declined.text).toContain('recusado');
    expect((await buyer.get('/')).text).toContain('Vagas disponíveis: 1');

    const approvedForm = await buyer.get(`/events/${eventId}/purchases/new`).expect(200);
    const approvedPurchase = await buyer
      .post(`/events/${eventId}/purchases`)
      .type('form')
      .send({ _csrf: csrfFrom(approvedForm.text), cardNumber: '1111111111110001' })
      .expect(303);
    expect((await buyer.get(approvedPurchase.headers.location).expect(200)).text).toContain('pendente');
    await new Promise((resolve) => setTimeout(resolve, 2_800));
    expect((await buyer.get(approvedPurchase.headers.location).expect(200)).text).toContain('confirmado');
    const persisted = await pool.query<{ statuses: string[]; tickets: number; jobs: number; occupied: number }>(
      `SELECT array_agg(t.status ORDER BY t.created_at ASC) AS statuses,
              count(t.id)::int AS tickets,
              count(j.id)::int AS jobs,
              count(t.id) FILTER (WHERE t.status IN ('pending', 'confirmed'))::int AS occupied
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id WHERE t.event_id = $1`,
      [eventId],
    );
    expect(persisted.rows).toEqual([{ statuses: ['declined', 'confirmed'], tickets: 2, jobs: 2, occupied: 1 }]);
    expect(approvedPurchase.headers.location).toMatch(/^\/purchases\/[0-9a-f-]+$/);
  }, 15_000);

  it('renders the current persisted status after F03 settles the payment job', async () => {
    const app = createApp();
    const eventId = await createEvent(2);
    const buyer = await loginParticipant(app);
    const form = await buyer.get(`/events/${eventId}/purchases/new`).expect(200);
    const submittedAt = performance.now();
    const purchase = await buyer
      .post(`/events/${eventId}/purchases`)
      .type('form')
      .send({ _csrf: csrfFrom(form.text), cardNumber: '1111111111110001' })
      .expect(303);
    expect(performance.now() - submittedAt).toBeLessThan(2_000);
    const ticketId = purchase.headers.location.split('/').at(-1)!;
    const initial = await buyer.get(purchase.headers.location).expect(200);
    expect(initial.text).toContain('pendente');
    await new Promise((resolve) => setTimeout(resolve, 2_800));
    const reloaded = await buyer.get(purchase.headers.location).expect(200);
    expect(reloaded.text).toContain('confirmado');
    const stored = await pool.query<{ status: string }>('SELECT status FROM tickets WHERE id = $1', [ticketId]);
    expect(stored.rows).toEqual([{ status: 'confirmed' }]);
  });

  it('provides a CSRF-protected logout form and invalidates the participant session', async () => {
    const app = createApp();
    const buyer = await loginParticipant(app);
    const ticketsPage = await buyer.get('/my/tickets').expect(200);
    expect(ticketsPage.text).toContain('action="/logout"');
    const logoutToken = csrfFrom(ticketsPage.text);

    await buyer.post('/logout').type('form').send({ _csrf: logoutToken }).expect(303);
    await buyer.get('/my/tickets').set('Accept', 'text/html').expect(303).expect('Location', '/login');
  });

  it('rejects purchase and logout posts without CSRF and leaves the participant session intact', async () => {
    const app = createApp();
    const eventId = await createEvent(1);
    const buyer = await loginParticipant(app);

    await buyer.post(`/events/${eventId}/purchases`).type('form').send({ cardNumber: '1111111111110001' }).expect(403);
    await buyer.post('/logout').type('form').send({}).expect(403);
    await buyer.get('/my/tickets').expect(200);

    const counts = await pool.query<{ tickets: number; jobs: number }>(
      `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = $1) AS tickets,
              (SELECT count(*)::int FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id WHERE t.event_id = $1) AS jobs`,
      [eventId],
    );
    expect(counts.rows).toEqual([{ tickets: 0, jobs: 0 }]);
  });

  it('removes canceled events from the storefront and renders a confirmed ticket as refunded', async () => {
    const app = createApp();
    const eventId = await createEvent(1);
    const event = await pool.query<{ name: string }>('SELECT name FROM events WHERE id = $1', [eventId]);
    const buyer = await loginParticipant(app);
    const form = await buyer.get(`/events/${eventId}/purchases/new`).expect(200);
    const purchase = await buyer.post(`/events/${eventId}/purchases`).type('form').send({
      _csrf: csrfFrom(form.text),
      cardNumber: '1111111111110001',
    }).expect(303);

    const ticketing = new TicketingService(new TicketingRepository(pool));
    await new Promise((resolve) => setTimeout(resolve, 2_800));
    const confirmedTicket = await ticketing.getTicket(purchase.headers.location.split('/').at(-1)!);
    expect(confirmedTicket).toMatchObject({ status: 'confirmed', checkedIn: false });
    const checkIn = await ticketing.checkInTicket({ eventId, code: confirmedTicket.code });
    expect(checkIn.result).toBe('Entrada liberada');
    const checkedInTicket = await ticketing.getTicket(confirmedTicket.id);
    expect(checkedInTicket).toMatchObject({ status: 'confirmed', checkedIn: true });
    expect((await buyer.get('/my/tickets').expect(200)).text).toContain('Status: confirmado');
    await ticketing.cancelEvent({ eventId, organizerId });

    const publicEvents = await buyer.get('/').expect(200);
    expect(publicEvents.text).not.toContain(event.rows[0]!.name);
    const tickets = await buyer.get('/my/tickets').expect(200);
    expect(tickets.text).toContain('estornado');
    const ticket = await pool.query<{ status: string; checked_in: boolean }>(
      'SELECT status, checked_in FROM tickets WHERE id = $1',
      [confirmedTicket.id],
    );
    expect(ticket.rows).toEqual([{ status: 'refunded', checked_in: true }]);
    expect(tickets.text).toContain('estornado');

    const pendingEventId = await createEvent(1);
    const pendingForm = await buyer.get(`/events/${pendingEventId}/purchases/new`).expect(200);
    const pendingPurchase = await buyer.post(`/events/${pendingEventId}/purchases`).type('form').send({
      _csrf: csrfFrom(pendingForm.text),
      cardNumber: '1111111111110003',
    }).expect(303);
    expect((await buyer.get(pendingPurchase.headers.location).expect(200)).text).toContain('pendente');
    await ticketing.cancelEvent({ eventId: pendingEventId, organizerId });
    const cancelledTickets = await buyer.get('/my/tickets').expect(200);
    expect(cancelledTickets.text).toContain('cancelado');
    const pendingTicketId = pendingPurchase.headers.location.split('/').at(-1)!;
    const cancelledTicket = await pool.query<{ status: string; checked_in: boolean }>(
      'SELECT status, checked_in FROM tickets WHERE id = $1',
      [pendingTicketId],
    );
    expect(cancelledTicket.rows).toEqual([{ status: 'cancelled', checked_in: false }]);
  });

  it('keeps confirmed tickets occupying capacity after the background worker settles approval', async () => {
    const app = createApp();
    const eventId = await createEvent(1);
    const buyer = await loginParticipant(app);
    const form = await buyer.get(`/events/${eventId}/purchases/new`).expect(200);
    const submittedAt = performance.now();
    const purchase = await buyer.post(`/events/${eventId}/purchases`).type('form').send({
      _csrf: csrfFrom(form.text),
      cardNumber: '1111111111110001',
    }).expect(303);
    expect(performance.now() - submittedAt).toBeLessThan(2_000);
    expect((await buyer.get(purchase.headers.location).expect(200)).text).toContain('pendente');
    expect((await buyer.get('/').expect(200)).text).toContain('Ingressos esgotados');

    await new Promise((resolve) => setTimeout(resolve, 2_800));
    expect((await buyer.get(purchase.headers.location).expect(200)).text).toContain('confirmado');
    expect((await buyer.get('/').expect(200)).text).toContain('Ingressos esgotados');

    const rejected = await buyer.post(`/events/${eventId}/purchases`).type('form').send({
      _csrf: csrfFrom(form.text),
      cardNumber: '1111111111110001',
    }).expect(409);
    expect(rejected.text).toContain('Ingressos esgotados');
    const persisted = await pool.query<{ status: string; tickets: number; jobs: number; occupied: number }>(
      `SELECT min(t.status) AS status, count(t.id)::int AS tickets, count(j.id)::int AS jobs,
              count(t.id) FILTER (WHERE t.status IN ('pending', 'confirmed'))::int AS occupied
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id WHERE t.event_id = $1`,
      [eventId],
    );
    expect(persisted.rows).toEqual([{ status: 'confirmed', tickets: 1, jobs: 1, occupied: 1 }]);
  });

  it('never includes a submitted PAN in captured application logs', async () => {
    const app = createApp();
    const eventId = await createEvent(1);
    const buyer = await loginParticipant(app);
    const form = await buyer.get(`/events/${eventId}/purchases/new`).expect(200);
    const pan = '1111111111110001';
    const logSpies = [
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'info').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
    ];
    try {
      const purchase = await buyer.post(`/events/${eventId}/purchases`).type('form').send({
        _csrf: csrfFrom(form.text),
        cardNumber: pan,
      }).expect(303);
      expect((await buyer.get(purchase.headers.location).expect(200)).text).toContain('pendente');
      await new Promise((resolve) => setTimeout(resolve, 2_800));
      expect((await buyer.get(purchase.headers.location).expect(200)).text).toContain('confirmado');
      const capturedLogs = logSpies.flatMap((spy) => spy.mock.calls.flat()).map(String).join('\n');
      expect(capturedLogs).not.toContain(pan);
    } finally {
      logSpies.forEach((spy) => spy.mockRestore());
    }
  });
});