import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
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
    name: `F06-cancel-${Date.now()}`,
    startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    venue: 'Cancellation Hall',
    capacity: 6,
    priceCents: 10_000,
  });
  await events.publish(actor, draft.id);
  eventId = draft.id;

  app = express();
  app.use(createSessionMiddleware(pool, 'f06-cancel-test-session-secret', false));
  app.use(express.urlencoded({ extended: false }));
  app.use(csrfProtection);
  app.use(createIdentityRouter(pool, false));
  app.use('/organizer', createOrganizerRouter(pool));
});

afterAll(async () => {
  if (eventId) {
    await pool.query('DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = $1)', [eventId]);
    await pool.query('DELETE FROM tickets WHERE event_id = $1', [eventId]);
    await pool.query('DELETE FROM events WHERE id = $1', [eventId]);
  }
  await closePool();
});

describe('F06 organizer cancellation', () => {
  it('delegates cancellation to F03 and keeps late settlement terminal', async () => {
    const repository = new TicketingRepository(pool);
    const ticketing = new TicketingService(repository, {
      schedulePayment: () => ({ outcome: 'approved', delayMs: 0 }),
    });
    const worker = new PaymentWorker(repository);
    const confirmed = await ticketing.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: `f06-cancel-confirmed-${Date.now()}@example.test`,
      cardNumber: '4111111111110001',
    });
    await worker.processDueJobs(eventId);
    expect((await ticketing.checkInTicket({ eventId, code: confirmed.code })).result).toBe('Entrada liberada');
    const pending = await ticketing.purchaseTicket({
      eventId,
      channel: 'partner',
      buyerEmail: `f06-cancel-pending-${Date.now()}@example.test`,
      cardNumber: '4111111111110004',
    });

    const organizer = await login();
    const management = await organizer.get(`/organizer/events/${eventId}`).expect(200);
    const token = csrfFrom(management.text);
    let releaseCandidate!: () => void;
    let candidateReady!: () => void;
    const candidateIsReady = new Promise<void>((resolve) => { candidateReady = resolve; });
    const holdCandidate = new Promise<void>((resolve) => { releaseCandidate = resolve; });
    const delayedWorker = new PaymentWorker(repository, {
      beforeProcessCandidate: async () => {
        candidateReady();
        await holdCandidate;
      },
    });
    const settlement = delayedWorker.processDueJobs(eventId);
    await candidateIsReady;

    await organizer.post(`/organizer/events/${eventId}/cancel`).type('form').send({ _csrf: token }).expect(303);
    releaseCandidate();
    expect(await settlement).toBe(0);

    const statuses = await pool.query<{ id: string; status: string; checked_in: boolean }>(
      'SELECT id, status, checked_in FROM tickets WHERE id = ANY($1::uuid[]) ORDER BY id',
      [[confirmed.ticketId, pending.ticketId]],
    );
    expect(statuses.rows).toEqual([
      { id: confirmed.ticketId, status: 'refunded', checked_in: true },
      { id: pending.ticketId, status: 'cancelled', checked_in: false },
    ].sort((left, right) => left.id.localeCompare(right.id)));
    const jobs = await pool.query<{ ticket_id: string; state: string; terminal_reason: string | null }>(
      'SELECT ticket_id, state, terminal_reason FROM payment_jobs WHERE ticket_id = ANY($1::uuid[]) ORDER BY ticket_id',
      [[confirmed.ticketId, pending.ticketId]],
    );
    expect(jobs.rows.find((job) => job.ticket_id === pending.ticketId)).toMatchObject({
      state: 'cancelled',
      terminal_reason: 'event_cancelled',
    });

    const event = await pool.query<{ status: string }>('SELECT status FROM events WHERE id = $1', [eventId]);
    expect(event.rows).toEqual([{ status: 'cancelled' }]);
    await organizer.post(`/organizer/events/${eventId}/cancel`).type('form').send({ _csrf: token }).expect(303);
    await organizer.get(`/organizer/events/${eventId}`).expect(200)
      .expect((response) => {
        expect(response.text).toContain('<dt>Confirmados</dt><dd>0</dd>');
        expect(response.text).toContain('<dt>Pendentes</dt><dd>0</dd>');
        expect(response.text).toContain('<dt>Check-ins</dt><dd>0</dd>');
        expect(response.text).toContain('<dt>Vagas disponíveis</dt><dd>0</dd>');
        expect(response.text).toMatch(/<dt>Receita<\/dt><dd>R\$\s*0,00<\/dd>/);
        expect(response.text).toContain('<dt>Estornados</dt><dd>1</dd>');
        expect(response.text).toContain('name="code"');
        expect(response.text).not.toContain('name="capacity"');
      });
    await organizer.post(`/organizer/events/${eventId}/edit`).type('form').send({
      _csrf: token,
      name: 'Must not change',
      startsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      venue: 'Changed Hall',
      capacity: '9',
      price: '200.00',
    }).expect(409);
    await organizer.post(`/organizer/events/${eventId}/publish`).type('form').send({ _csrf: token }).expect(409);
    expect((await ticketing.getTicket(confirmed.ticketId)).checkedIn).toBe(true);
  });
});
