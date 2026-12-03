import express from 'express';
import request from 'supertest';
import type { PoolClient } from 'pg';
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
import type { TicketingRepositoryPort } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';

let organizerId: string;
let participantId: string;
let eventId: string;
let otherEventId: string;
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

async function createPublishedEvent(name: string): Promise<string> {
  const service = new EventsService(new EventsRepository(pool));
  const actor = { id: organizerId, role: 'organizer' as const };
  const draft = await service.createDraft(actor, {
    name,
    startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    venue: 'Check-in Hall',
    capacity: 8,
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
  eventId = await createPublishedEvent(`F06-checkin-${Date.now()}`);
  otherEventId = await createPublishedEvent(`F06-checkin-other-${Date.now()}`);
  app = express();
  app.use(createSessionMiddleware(pool, 'f06-checkin-test-session-secret', false));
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

describe('F06 organizer check-in', () => {
  it('returns not-confirmed before already-used for the synthetic combined state', async () => {
    let checkInWriteAttempted = false;
    const repository = {
      transaction: async (work: (client: PoolClient) => Promise<unknown>) => work({} as PoolClient),
      findEventForUpdate: async () => ({
        id: eventId,
        organizerId,
        name: 'F06 synthetic precedence',
        startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
        venue: 'Check-in Hall',
        capacity: 8,
        priceCents: 10_000,
        status: 'published' as const,
      }),
      findTicketByCodeForUpdate: async () => ({
        id: '00000000-0000-4000-8000-000000000001',
        eventId,
        participantUserId: null,
        buyerEmail: 'synthetic@example.test',
        channel: 'partner' as const,
        code: 'F06-SYNTHETIC-USED-PENDING',
        status: 'pending' as const,
        checkedIn: true,
        pricePaidCents: 10_000,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        checkedInAt: new Date().toISOString(),
      }),
      checkInTicket: async () => {
        checkInWriteAttempted = true;
        return false;
      },
    } as unknown as TicketingRepositoryPort;

    const result = await new TicketingService(repository).checkInTicket({
      eventId,
      code: 'F06-SYNTHETIC-USED-PENDING',
    });

    expect(result).toEqual({ result: 'Ingresso não confirmado' });
    expect(checkInWriteAttempted).toBe(false);
  });

  it('displays the exact F03 result precedence and releases a ticket only once under concurrency', async () => {
    const repository = new TicketingRepository(pool);
    const ticketing = new TicketingService(repository, {
      schedulePayment: (cardNumber) => ({
        outcome: cardNumber.endsWith('0002') ? 'declined' : 'approved',
        delayMs: cardNumber.endsWith('0004') ? 35_000 : 0,
      }),
    });
    const worker = new PaymentWorker(repository);
    const confirmed = await ticketing.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: `f06-checkin-confirmed-${Date.now()}@example.test`,
      cardNumber: '4111111111110001',
    });
    const declined = await ticketing.purchaseTicket({
      eventId,
      channel: 'partner',
      buyerEmail: `f06-checkin-declined-${Date.now()}@example.test`,
      cardNumber: '4111111111110002',
    });
    const pending = await ticketing.purchaseTicket({
      eventId,
      channel: 'partner',
      buyerEmail: `f06-checkin-pending-${Date.now()}@example.test`,
      cardNumber: '4111111111110004',
    });
    const other = await ticketing.purchaseTicket({
      eventId: otherEventId,
      channel: 'partner',
      buyerEmail: `f06-checkin-other-${Date.now()}@example.test`,
      cardNumber: '4111111111110001',
    });
    await worker.processDueJobs(eventId);
    await worker.processDueJobs(otherEventId);

    const organizer = await login();
    const management = await organizer.get(`/organizer/events/${eventId}`).expect(200);
    const token = csrfFrom(management.text);
    const submit = (code: string) => organizer.post(`/organizer/events/${eventId}/check-in`)
      .type('form').send({ _csrf: token, code });
    const expectResult = async (code: string, message: string) => {
      const response = await submit(code).expect(200);
      expect(response.text).toContain(`<p role="status">${message}</p>`);
    };

    await expectResult('F06-UNKNOWN-TICKET-CODE', 'Ingresso inválido para este evento');
    await expectResult(other.code, 'Ingresso inválido para este evento');
    await expectResult(pending.code, 'Ingresso não confirmado');
    await expectResult(declined.code, 'Ingresso não confirmado');

    const simultaneous = await Promise.all([submit(confirmed.code), submit(confirmed.code)]);
    expect(simultaneous.map((response) => response.text).filter((text) => text.includes('<p role="status">Entrada liberada</p>'))).toHaveLength(1);
    expect(simultaneous.map((response) => response.text).filter((text) => text.includes('<p role="status">Ingresso já utilizado</p>'))).toHaveLength(1);
    expect((await ticketing.getTicket(confirmed.ticketId)).checkedIn).toBe(true);
    await expectResult(confirmed.code, 'Ingresso já utilizado');

    await organizer.post(`/organizer/events/${eventId}/cancel`).type('form').send({ _csrf: token }).expect(303);
    await expectResult('F06-UNKNOWN-TICKET-CODE', 'Ingresso inválido para este evento');
    await expectResult(other.code, 'Ingresso inválido para este evento');
    await expectResult(confirmed.code, 'Evento cancelado');
    await expectResult(pending.code, 'Evento cancelado');
    await expectResult(declined.code, 'Evento cancelado');
    expect((await ticketing.getTicket(pending.ticketId)).status).toBe('cancelled');
    expect((await ticketing.getTicket(declined.ticketId)).status).toBe('declined');
  });
});
