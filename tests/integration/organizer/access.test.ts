import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { createIdentityRouter } from '../../../src/modules/identity/routes.js';
import { createSessionMiddleware } from '../../../src/modules/identity/session-store.js';
import { csrfProtection } from '../../../src/modules/identity/csrf.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { createOrganizerRouter } from '../../../src/modules/organizer/organizer.routes.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';

const eventIds: string[] = [];
const csrfFrom = (html: string) => {
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
  if (!token) throw new Error('Form did not contain a CSRF token');
  return token;
};

function expectNoLeakedFields(
  response: {
    readonly headers: Readonly<Record<string, unknown>>;
    readonly text?: string;
    readonly body?: unknown;
  },
  sensitiveValues: readonly string[],
): void {
  const responseContent = JSON.stringify({ headers: response.headers, text: response.text, body: response.body });
  for (const value of sensitiveValues) expect(responseContent).not.toContain(value);
}

function createTestApp() {
  const app = express();
  app.use(createSessionMiddleware(pool, 'f06-integration-test-session-secret', false));
  app.use(express.urlencoded({ extended: false }));
  app.use(csrfProtection);
  app.use(createIdentityRouter(pool, false));
  app.use('/organizer', createOrganizerRouter(pool));
  return app;
}

async function login(app: express.Express, email: string, password: string) {
  const client = request.agent(app);
  const page = await client.get('/login').expect(200);
  await client.post('/login').type('form').send({
    _csrf: csrfFrom(page.text),
    email,
    password,
  }).expect(303);
  return client;
}

async function createPublishedEvent(organizerId: string, name: string): Promise<string> {
  const service = new EventsService(new EventsRepository(pool));
  const actor = { id: organizerId, role: 'organizer' as const };
  const draft = await service.createDraft(actor, {
    name,
    startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    venue: `${name} Hall`,
    capacity: 4,
    priceCents: 2_500,
  });
  await service.publish(actor, draft.id);
  eventIds.push(draft.id);
  return draft.id;
}

let organizerAId: string;
let organizerBId: string;
let app: express.Express;
let eventAId: string;
let eventBId: string;
let eventBDraftId: string;
let eventATicketCode: string;
let eventBTicketCode: string;
const eventAName = `F06-owned-A-${Date.now()}`;
const eventASecondName = `F06-owned-A-second-${Date.now()}`;
const eventBName = `F06-owned-B-${Date.now()}`;

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
  const users = await pool.query<{ id: string; email: string }>(
    'SELECT id, email FROM users WHERE email = ANY($1::text[])',
    [['organizador-a@catraca.local', 'organizador-b@catraca.local']],
  );
  organizerAId = users.rows.find((user) => user.email === 'organizador-a@catraca.local')!.id;
  organizerBId = users.rows.find((user) => user.email === 'organizador-b@catraca.local')!.id;
  eventAId = await createPublishedEvent(organizerAId, eventAName);
  await createPublishedEvent(organizerAId, eventASecondName);
  eventBId = await createPublishedEvent(organizerBId, eventBName);
  const ticketing = new TicketingService(new TicketingRepository(pool), {
    schedulePayment: () => ({ outcome: 'approved', delayMs: 0 }),
  });
  const eventATicket = await ticketing.purchaseTicket({
    eventId: eventAId,
    channel: 'partner',
    buyerEmail: `f06-owner-a-ticket-${Date.now()}@example.test`,
    cardNumber: '4111111111110001',
  });
  eventATicketCode = eventATicket.code;
  await new PaymentWorker(new TicketingRepository(pool)).processDueJobs(eventAId);
  const foreignTicket = await new TicketingService(new TicketingRepository(pool)).purchaseTicket({
    eventId: eventBId,
    channel: 'partner',
    buyerEmail: `f06-foreign-ticket-${Date.now()}@example.test`,
    cardNumber: '4111111111110001',
  });
  eventBTicketCode = foreignTicket.code;
  const draft = await new EventsService(new EventsRepository(pool)).createDraft(
    { id: organizerBId, role: 'organizer' },
    {
      name: `${eventBName}-draft`,
      startsAt: new Date(Date.now() + 4 * 86_400_000).toISOString(),
      venue: 'Private draft venue',
      capacity: 3,
      priceCents: 3_500,
    },
  );
  eventBDraftId = draft.id;
  eventIds.push(draft.id);
  app = createTestApp();
});

afterAll(async () => {
  if (eventIds.length > 0) {
    await pool.query('DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = ANY($1::uuid[]))', [eventIds]);
    await pool.query('DELETE FROM tickets WHERE event_id = ANY($1::uuid[])', [eventIds]);
    await pool.query('DELETE FROM events WHERE id = ANY($1::uuid[])', [eventIds]);
  }
  await closePool();
});

describe('F06 organizer event access', () => {
  it('shows each owner all of their own events and none belonging to the other owner', async () => {
    const organizerA = await login(app, 'organizador-a@catraca.local', 'CatracaOrgA!2026');
    const organizerB = await login(app, 'organizador-b@catraca.local', 'CatracaOrgB!2026');

    const listA = await organizerA.get('/organizer/events').set('Accept', 'text/html').expect(200);
    expect(listA.text).toContain(eventAName);
    expect(listA.text).toContain(eventASecondName);
    expect(listA.text).not.toContain(eventBName);
    expect(listA.text).not.toContain(`/organizer/events/${eventBId}`);
    expect(listA.text).not.toContain(`/organizer/events/${eventBDraftId}`);
    expectNoLeakedFields(listA, [
      eventBName,
      `${eventBName} Hall`,
      `${eventBName}-draft`,
      'Private draft venue',
      '2500',
      '3500',
      eventBTicketCode,
    ]);

    const listB = await organizerB.get('/organizer/events').set('Accept', 'text/html').expect(200);
    expect(listB.text).toContain(eventBName);
    expect(listB.text).toContain(`${eventBName}-draft`);
    expect(listB.text).not.toContain(eventAName);
    expect(listB.text).not.toContain(eventASecondName);
    expect(listB.text).not.toContain(`/organizer/events/${eventAId}`);
    expectNoLeakedFields(listB, [eventAName, `${eventAName} Hall`, eventASecondName, '2500']);

    const ownPublishedPage = await organizerB.get(`/organizer/events/${eventBId}`).expect(200);
    expect(ownPublishedPage.text).toContain(eventBName);
    expect(ownPublishedPage.text).toContain(`${eventBName} Hall`);
    const ownDraftPage = await organizerB.get(`/organizer/events/${eventBDraftId}`).expect(200);
    expect(ownDraftPage.text).toContain(`${eventBName}-draft`);
    expect(ownDraftPage.text).toContain('Private draft venue');
  });

  it('mounts organizer operations in the production application composition', async () => {
    const composedApp = createApp({
      config: {
        databaseUrl: process.env.DATABASE_URL ?? 'postgres://catraca:catraca@localhost:5432/catraca',
        sessionSecret: 'f06-app-composition-secret-with-more-than-32-characters',
        partnerApiKey: 'f06-composition-test-key',
        nodeEnv: 'test',
        port: 3000,
        host: '127.0.0.1',
        cookieSecure: false,
        trustProxy: false,
      },
      database: pool,
    });
    const organizer = request.agent(composedApp);
    const loginPage = await organizer.get('/login').expect(200);
    await organizer.post('/login').type('form').send({
      _csrf: csrfFrom(loginPage.text),
      email: 'organizador-a@catraca.local',
      password: 'CatracaOrgA!2026',
    }).expect(303);

    const response = await organizer.get('/organizer/events').set('Accept', 'text/html');
    expect(response.status).toBe(200);
    expect(response.text).toContain(eventAName);

    const management = await organizer.get(`/organizer/events/${eventAId}`).set('Accept', 'text/html');
    expect(management.status).toBe(200);
    expect(management.text).toContain('Check in ticket');
    expect(management.text).toContain('<dt>Confirmados</dt>');
  });

  it('lists and opens only the authenticated organizer’s own events', async () => {
    const organizerA = await login(app, 'organizador-a@catraca.local', 'CatracaOrgA!2026');
    const list = await organizerA.get('/organizer/events').set('Accept', 'text/html').expect(200);
    expect(list.text).toContain(eventAName);
    expect(list.text).not.toContain(eventBName);

    const ownPage = await organizerA.get(`/organizer/events/${eventAId}`).set('Accept', 'text/html').expect(200);
    expect(ownPage.text).toContain(eventAName);

    const otherPage = await organizerA.get(`/organizer/events/${eventBId}`).set('Accept', 'text/html').expect(404);
    const foreignValues = [
      eventBName,
      `${eventBName} Hall`,
      `${eventBName}-draft`,
      'Private draft venue',
      '2500',
      '3500',
      'published',
      'draft',
      eventBTicketCode,
    ];
    expectNoLeakedFields(otherPage, foreignValues);
    const otherDraftPage = await organizerA.get(`/organizer/events/${eventBDraftId}`).expect(404);
    expectNoLeakedFields(otherDraftPage, foreignValues);

    const missingPage = await organizerA.get('/organizer/events/ffffffff-ffff-4fff-8fff-ffffffffffff')
      .set('Accept', 'text/html').expect(404);
    expect(missingPage.body).toEqual(otherPage.body);
  });

  it('requires an organizer role for the list and direct management URL', async () => {
    const protectedValues = [eventAName, `${eventAName} Hall`, '2500', 'published'];
    const visitor = request.agent(app);
    const visitorList = await visitor.get('/organizer/events').set('Accept', 'text/html').expect(303).expect('Location', '/login');
    expectNoLeakedFields(visitorList, protectedValues);
    const visitorPage = await visitor.get(`/organizer/events/${eventAId}`).set('Accept', 'text/html').expect(303).expect('Location', '/login');
    expectNoLeakedFields(visitorPage, protectedValues);

    const participant = await login(app, 'participante@catraca.local', 'CatracaParticipante!2026');
    const participantList = await participant.get('/organizer/events').set('Accept', 'text/html').expect(403);
    expectNoLeakedFields(participantList, protectedValues);
    const denied = await participant.get(`/organizer/events/${eventAId}`).set('Accept', 'text/html').expect(403);
    expectNoLeakedFields(denied, protectedValues);
  });

  it('authorizes every management read and mutation against the event owner', async () => {
    const organizerA = await login(app, 'organizador-a@catraca.local', 'CatracaOrgA!2026');
    const ownPage = await organizerA.get(`/organizer/events/${eventAId}`).expect(200);
    const token = csrfFrom(ownPage.text);

    const foreignValues = [
      eventBName,
      `${eventBName} Hall`,
      `${eventBName}-draft`,
      'Private draft venue',
      '2500',
      '3500',
      'published',
      'draft',
      eventBTicketCode,
    ];
    const before = await pool.query(
      `SELECT id, name, starts_at::text AS starts_at, venue, capacity, price_cents, status
       FROM events WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [[eventBId, eventBDraftId]],
    );
    const ticketBefore = await pool.query(
      'SELECT id, status, checked_in FROM tickets WHERE event_id = $1 AND code = $2',
      [eventBId, eventBTicketCode],
    );
    const jobBefore = await pool.query(
      `SELECT state, outcome, terminal_reason, due_at::text AS due_at
       FROM payment_jobs WHERE ticket_id = (SELECT id FROM tickets WHERE code = $1)`,
      [eventBTicketCode],
    );

    const foreignPage = await organizerA.get(`/organizer/events/${eventBId}`).expect(404);
    expectNoLeakedFields(foreignPage, foreignValues);
    const edit = await organizerA.post(`/organizer/events/${eventBId}/edit`).type('form').send({
      _csrf: token,
      name: 'F06-forged-event-edit',
      startsAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
      venue: 'F06-forged-venue',
      capacity: '99',
      price: '999.00',
    }).expect(404);
    expectNoLeakedFields(edit, [...foreignValues, 'F06-forged-event-edit', 'F06-forged-venue', '999.00']);
    const publish = await organizerA.post(`/organizer/events/${eventBDraftId}/publish`).type('form').send({ _csrf: token }).expect(404);
    expectNoLeakedFields(publish, foreignValues);
    const cancel = await organizerA.post(`/organizer/events/${eventBId}/cancel`).type('form').send({ _csrf: token }).expect(404);
    expectNoLeakedFields(cancel, foreignValues);
    const checkIn = await organizerA.post(`/organizer/events/${eventBId}/check-in`)
      .type('form').send({ _csrf: token, code: eventBTicketCode }).expect(404);
    expectNoLeakedFields(checkIn, foreignValues);

    const after = await pool.query(
      `SELECT id, name, starts_at::text AS starts_at, venue, capacity, price_cents, status
       FROM events WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [[eventBId, eventBDraftId]],
    );
    expect(after.rows).toEqual(before.rows);
    const ticketAfter = await pool.query(
      'SELECT id, status, checked_in FROM tickets WHERE event_id = $1 AND code = $2',
      [eventBId, eventBTicketCode],
    );
    expect(ticketAfter.rows).toEqual(ticketBefore.rows);
    const jobAfter = await pool.query(
      `SELECT state, outcome, terminal_reason, due_at::text AS due_at
       FROM payment_jobs WHERE ticket_id = (SELECT id FROM tickets WHERE code = $1)`,
      [eventBTicketCode],
    );
    expect(jobAfter.rows).toEqual(jobBefore.rows);
  });

  it('denies visitor and participant mutations even when their CSRF token is valid', async () => {
    const operationPaths = [
      `/organizer/events/${eventAId}/edit`,
      `/organizer/events/${eventAId}/publish`,
      `/organizer/events/${eventAId}/cancel`,
      `/organizer/events/${eventAId}/check-in`,
      `/organizer/events/${eventBDraftId}/publish`,
    ];
    const protectedValues = [
      eventAName,
      `${eventAName} Hall`,
      eventBName,
      `${eventBName}-draft`,
      'Private draft venue',
      '2500',
      '3500',
      'published',
      'draft',
      'F06-UNKNOWN-TICKET-CODE',
      eventATicketCode,
    ];
    const visitor = request.agent(app);
    const visitorForm = await visitor.get('/login').expect(200);
    const visitorToken = csrfFrom(visitorForm.text);
    const visitorDraftPage = await visitor.get(`/organizer/events/${eventBDraftId}`)
      .set('Accept', 'text/html')
      .expect(303);
    expect(visitorDraftPage.headers.location).toBe('/login');
    expectNoLeakedFields(visitorDraftPage, protectedValues);
    const eventBefore = await pool.query(
      `SELECT id, name, starts_at::text AS starts_at, venue, capacity, price_cents, status
       FROM events WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [[eventAId, eventBDraftId]],
    );
    const ticketsBefore = await pool.query(
      `SELECT id, event_id, status, checked_in, price_paid_cents
       FROM tickets WHERE event_id = ANY($1::uuid[]) ORDER BY id`,
      [[eventAId, eventBDraftId]],
    );
    const jobsBefore = await pool.query(
      `SELECT ticket_id, state, outcome, terminal_reason, due_at::text AS due_at
       FROM payment_jobs WHERE ticket_id IN (
         SELECT id FROM tickets WHERE event_id = ANY($1::uuid[])
       ) ORDER BY ticket_id`,
      [[eventAId, eventBDraftId]],
    );
    for (const path of operationPaths) {
      const response = await visitor.post(path).set('Accept', 'text/html').type('form')
        .send({ _csrf: visitorToken, code: eventATicketCode })
        .expect(303).expect('Location', '/login');
      expectNoLeakedFields(response, protectedValues);
    }

    const participant = await login(app, 'participante@catraca.local', 'CatracaParticipante!2026');
    const participantForm = await participant.get('/login').expect(200);
    const participantToken = csrfFrom(participantForm.text);
    const participantDraftPage = await participant.get(`/organizer/events/${eventBDraftId}`).expect(403);
    expectNoLeakedFields(participantDraftPage, protectedValues);
    for (const path of operationPaths) {
      const response = await participant.post(path).type('form')
        .send({ _csrf: participantToken, code: eventATicketCode })
        .expect(403);
      expectNoLeakedFields(response, protectedValues);
    }
    const eventAfter = await pool.query(
      `SELECT id, name, starts_at::text AS starts_at, venue, capacity, price_cents, status
       FROM events WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [[eventAId, eventBDraftId]],
    );
    expect(eventAfter.rows).toEqual(eventBefore.rows);
    const ticketsAfter = await pool.query(
      `SELECT id, event_id, status, checked_in, price_paid_cents
       FROM tickets WHERE event_id = ANY($1::uuid[]) ORDER BY id`,
      [[eventAId, eventBDraftId]],
    );
    expect(ticketsAfter.rows).toEqual(ticketsBefore.rows);
    const jobsAfter = await pool.query(
      `SELECT ticket_id, state, outcome, terminal_reason, due_at::text AS due_at
       FROM payment_jobs WHERE ticket_id IN (
         SELECT id FROM tickets WHERE event_id = ANY($1::uuid[])
       ) ORDER BY ticket_id`,
      [[eventAId, eventBDraftId]],
    );
    expect(jobsAfter.rows).toEqual(jobsBefore.rows);
  });

  it('rejects forged mutations without a valid CSRF token', async () => {
    const organizerA = await login(app, 'organizador-a@catraca.local', 'CatracaOrgA!2026');
    await organizerA.post(`/organizer/events/${eventAId}/cancel`).type('form').send({}).expect(403);
    const current = await pool.query<{ status: string }>('SELECT status FROM events WHERE id = $1', [eventAId]);
    expect(current.rows).toEqual([{ status: 'published' }]);
  });
});