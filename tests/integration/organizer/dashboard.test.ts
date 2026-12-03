import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { csrfProtection } from '../../../src/modules/identity/csrf.js';
import { createIdentityRouter } from '../../../src/modules/identity/routes.js';
import { createSessionMiddleware } from '../../../src/modules/identity/session-store.js';
import { createOrganizerRouter } from '../../../src/modules/organizer/organizer.routes.js';
import { OrganizerService } from '../../../src/modules/organizer/organizer.service.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';

let organizerId: string;
let participantId: string;
let activeEventId: string;
let cancelledEventId: string;
let app: express.Express;
const eventIds: string[] = [];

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

async function createPublishedEvent(name: string, capacity: number): Promise<string> {
  const service = new EventsService(new EventsRepository(pool));
  const actor = { id: organizerId, role: 'organizer' as const };
  const draft = await service.createDraft(actor, {
    name,
    startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    venue: 'Dashboard Hall',
    capacity,
    priceCents: 10_000,
  });
  await service.publish(actor, draft.id);
  eventIds.push(draft.id);
  return draft.id;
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
  activeEventId = await createPublishedEvent(`F06-dashboard-active-${Date.now()}`, 6);
  cancelledEventId = await createPublishedEvent(`F06-dashboard-cancelled-${Date.now()}`, 6);
  app = express();
  app.use(createSessionMiddleware(pool, 'f06-dashboard-test-session-secret', false));
  app.use(express.urlencoded({ extended: false }));
  app.use(csrfProtection);
  app.use(createIdentityRouter(pool, false));
  app.use('/organizer', createOrganizerRouter(pool));
});

afterAll(async () => {
  if (eventIds.length > 0) {
    await pool.query('DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = ANY($1::uuid[]))', [eventIds]);
    await pool.query('DELETE FROM tickets WHERE event_id = ANY($1::uuid[])', [eventIds]);
    await pool.query('DELETE FROM events WHERE id = ANY($1::uuid[])', [eventIds]);
  }
  await closePool();
});

describe('F06 organizer dashboard', () => {
  it('uses the owner-scoped F03 snapshot for a coherent dashboard read', async () => {
    const eventId = await createPublishedEvent(`F06-dashboard-snapshot-${Date.now()}`, 4);
    const eventsRepository = new EventsRepository(pool);
    const ticketing = new TicketingService(new TicketingRepository(pool));
    const getSnapshot = vi.spyOn(ticketing, 'getOwnedEventSalesSnapshot');
    const organizerService = new OrganizerService(
      eventsRepository,
      new EventsService(eventsRepository),
      ticketing,
    );

    const querySpy = vi.spyOn(pool, 'query');
    let dashboard;
    try {
      dashboard = await organizerService.getDashboard(organizerId, eventId);
      const ownerSnapshotStatementCount = querySpy.mock.calls.filter(([query]) =>
        typeof query === 'string' &&
        query.includes('FROM events e LEFT JOIN tickets t') &&
        query.includes('WHERE e.organizer_id = $1 AND e.id = $2'),
      ).length;
      expect(ownerSnapshotStatementCount).toBe(1);
    } finally {
      querySpy.mockRestore();
    }

    expect(getSnapshot).toHaveBeenCalledTimes(1);
    expect(getSnapshot).toHaveBeenCalledWith(organizerId, eventId);
    expect(dashboard).not.toBeNull();
    expect(dashboard!.event.capacity).toBe(
      dashboard!.summary.availableSeats + dashboard!.summary.pending + dashboard!.summary.confirmed,
    );
  });

  it('uses the F03 snapshot for both channels and historical ticket prices, including cancelled-event projections', async () => {
    const repository = new TicketingRepository(pool);
    const ticketing = new TicketingService(repository, {
      schedulePayment: (cardNumber) => ({
        outcome: cardNumber.endsWith('0002') ? 'declined' : 'approved',
        delayMs: cardNumber.endsWith('0004') ? 35_000 : 0,
      }),
    });
    const worker = new PaymentWorker(repository);
    const organizer = await login();

    const storefront = await ticketing.purchaseTicket({
      eventId: activeEventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: `f06-dashboard-storefront-${Date.now()}@example.test`,
      cardNumber: '4111111111110001',
    });
    await worker.processDueJobs(activeEventId);
    const ownPage = await organizer.get(`/organizer/events/${activeEventId}`).expect(200);
    const token = csrfFrom(ownPage.text);
    await organizer.post(`/organizer/events/${activeEventId}/edit`).type('form').send({
      _csrf: token,
      name: 'F06 dashboard price updated',
      startsAt: new Date(Date.now() + 4 * 86_400_000).toISOString(),
      venue: 'Dashboard Hall Updated',
      capacity: '6',
      price: '150.00',
    }).expect(303);

    const partner = await ticketing.purchaseTicket({
      eventId: activeEventId,
      channel: 'partner',
      buyerEmail: `f06-dashboard-partner-${Date.now()}@example.test`,
      cardNumber: '4111111111110001',
    });
    const pending = await ticketing.purchaseTicket({
      eventId: activeEventId,
      channel: 'partner',
      buyerEmail: `f06-dashboard-pending-${Date.now()}@example.test`,
      cardNumber: '4111111111110004',
    });
    const declined = await ticketing.purchaseTicket({
      eventId: activeEventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: `f06-dashboard-declined-${Date.now()}@example.test`,
      cardNumber: '4111111111110002',
    });
    await worker.processDueJobs(activeEventId);
    expect((await ticketing.checkInTicket({ eventId: activeEventId, code: storefront.code })).result).toBe('Entrada liberada');

    const activePage = await organizer.get(`/organizer/events/${activeEventId}`).expect(200);
    expect(activePage.text).toContain('<dt>Confirmados</dt><dd>2</dd>');
    expect(activePage.text).toContain('<dt>Pendentes</dt><dd>1</dd>');
    expect(activePage.text).toContain('<dt>Check-ins</dt><dd>1</dd>');
    expect(activePage.text).toContain('<dt>Vagas disponíveis</dt><dd>3</dd>');
    expect(activePage.text).toMatch(/<dt>Receita<\/dt><dd>R\$\s*250,00<\/dd>/);
    expect(activePage.text).toContain('<dt>Estornados</dt><dd>0</dd>');

    const ticketRows = await pool.query<{
      id: string;
      channel: string;
      status: string;
      price_paid_cents: number;
      checked_in: boolean;
      checked_in_at: Date | null;
    }>(
      'SELECT id, channel, status, price_paid_cents, checked_in, checked_in_at FROM tickets WHERE id = ANY($1::uuid[]) ORDER BY id',
      [[storefront.ticketId, partner.ticketId, pending.ticketId, declined.ticketId]],
    );
    expect(ticketRows.rows).toHaveLength(4);
    expect(ticketRows.rows.some((ticket) => ticket.id === storefront.ticketId && ticket.channel === 'storefront' && ticket.status === 'confirmed' && ticket.price_paid_cents === 10_000 && ticket.checked_in && ticket.checked_in_at instanceof Date)).toBe(true);
    expect(ticketRows.rows.some((ticket) => ticket.id === partner.ticketId && ticket.channel === 'partner' && ticket.status === 'confirmed' && ticket.price_paid_cents === 15_000)).toBe(true);
    expect(ticketRows.rows.some((ticket) => ticket.id === pending.ticketId && ticket.status === 'pending')).toBe(true);
    expect(ticketRows.rows.some((ticket) => ticket.id === declined.ticketId && ticket.status === 'declined')).toBe(true);

    const cancelledConfirmed = await ticketing.purchaseTicket({
      eventId: cancelledEventId,
      channel: 'partner',
      buyerEmail: `f06-cancelled-confirmed-${Date.now()}@example.test`,
      cardNumber: '4111111111110001',
    });
    await worker.processDueJobs(cancelledEventId);
    await ticketing.checkInTicket({ eventId: cancelledEventId, code: cancelledConfirmed.code });
    const cancelledConfirmedUnused = await ticketing.purchaseTicket({
      eventId: cancelledEventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: `f06-cancelled-confirmed-unused-${Date.now()}@example.test`,
      cardNumber: '4111111111110001',
    });
    await worker.processDueJobs(cancelledEventId);
    const cancelledPending = await ticketing.purchaseTicket({
      eventId: cancelledEventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: `f06-cancelled-pending-${Date.now()}@example.test`,
      cardNumber: '4111111111110004',
    });
    const cancelledPage = await organizer.get(`/organizer/events/${cancelledEventId}`).expect(200);
    await organizer.post(`/organizer/events/${cancelledEventId}/cancel`).type('form').send({
      _csrf: csrfFrom(cancelledPage.text),
    }).expect(303);

    const cancelledDashboard = await organizer.get(`/organizer/events/${cancelledEventId}`).expect(200);
    expect(cancelledDashboard.text).toContain('<dt>Confirmados</dt><dd>0</dd>');
    expect(cancelledDashboard.text).toContain('<dt>Pendentes</dt><dd>0</dd>');
    expect(cancelledDashboard.text).toContain('<dt>Check-ins</dt><dd>0</dd>');
    expect(cancelledDashboard.text).toContain('<dt>Vagas disponíveis</dt><dd>0</dd>');
    expect(cancelledDashboard.text).toMatch(/<dt>Receita<\/dt><dd>R\$\s*0,00<\/dd>/);
    expect(cancelledDashboard.text).toContain('<dt>Estornados</dt><dd>2</dd>');
    expect((await ticketing.getTicket(cancelledConfirmed.ticketId)).checkedIn).toBe(true);
    expect((await ticketing.getTicket(cancelledConfirmed.ticketId)).status).toBe('refunded');
    expect((await ticketing.getTicket(cancelledConfirmedUnused.ticketId)).status).toBe('refunded');
    expect((await ticketing.getTicket(cancelledConfirmedUnused.ticketId)).checkedIn).toBe(false);
    expect((await ticketing.getTicket(cancelledPending.ticketId)).status).toBe('cancelled');
    const cancelledStateCounts = await pool.query<{ refunded: number; cancelled: number; checked_in_history: number }>(
      `SELECT count(*) FILTER (WHERE status = 'refunded')::int AS refunded,
              count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
              count(*) FILTER (WHERE status = 'refunded' AND checked_in = true AND checked_in_at IS NOT NULL)::int AS checked_in_history
       FROM tickets WHERE event_id = $1`,
      [cancelledEventId],
    );
    expect(cancelledStateCounts.rows).toEqual([{ refunded: 2, cancelled: 1, checked_in_history: 1 }]);
  });
});
