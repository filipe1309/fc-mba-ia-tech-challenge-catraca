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
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';

const eventIds: string[] = [];
const csrfFrom = (html: string) => {
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
  if (!token) throw new Error('Form did not contain a CSRF token');
  return token;
};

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
let eventBTicketCode: string;
const eventAName = `F06-owned-A-${Date.now()}`;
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
  eventBId = await createPublishedEvent(organizerBId, eventBName);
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
    expect(otherPage.text).not.toContain(eventBName);
    expect(otherPage.text).not.toContain('2500');

    const missingPage = await organizerA.get('/organizer/events/ffffffff-ffff-4fff-8fff-ffffffffffff')
      .set('Accept', 'text/html').expect(404);
    expect(missingPage.body).toEqual(otherPage.body);
  });

  it('requires an organizer role for the list and direct management URL', async () => {
    await request(app).get('/organizer/events').set('Accept', 'text/html').expect(303).expect('Location', '/login');
    await request(app).get(`/organizer/events/${eventAId}`).set('Accept', 'text/html').expect(303).expect('Location', '/login');

    const participant = await login(app, 'participante@catraca.local', 'CatracaParticipante!2026');
    await participant.get('/organizer/events').set('Accept', 'text/html').expect(403);
    const denied = await participant.get(`/organizer/events/${eventAId}`).set('Accept', 'text/html').expect(403);
    expect(denied.text).not.toContain(eventAName);
  });

  it('authorizes every management read and mutation against the event owner', async () => {
    const organizerA = await login(app, 'organizador-a@catraca.local', 'CatracaOrgA!2026');
    const ownPage = await organizerA.get(`/organizer/events/${eventAId}`).expect(200);
    const token = csrfFrom(ownPage.text);

    await organizerA.get(`/organizer/events/${eventBId}`).expect(404);
    await organizerA.post(`/organizer/events/${eventBId}/edit`).type('form').send({ _csrf: token }).expect(404);
    await organizerA.post(`/organizer/events/${eventBDraftId}/publish`).type('form').send({ _csrf: token }).expect(404);
    await organizerA.post(`/organizer/events/${eventBId}/cancel`).type('form').send({ _csrf: token }).expect(404);
    const checkIn = await organizerA.post(`/organizer/events/${eventBId}/check-in`)
      .type('form').send({ _csrf: token, code: eventBTicketCode }).expect(404);
    expect(checkIn.text).not.toContain(eventBTicketCode);

    const state = await pool.query<{ id: string; status: string }>(
      'SELECT id, status FROM events WHERE id = ANY($1::uuid[]) ORDER BY id',
      [[eventBId, eventBDraftId]],
    );
    expect(state.rows).toEqual([
      { id: eventBId, status: 'published' },
      { id: eventBDraftId, status: 'draft' },
    ].sort((left, right) => left.id.localeCompare(right.id)));
  });

  it('denies visitor and participant mutations even when their CSRF token is valid', async () => {
    const operationPaths = [
      `/organizer/events/${eventAId}/edit`,
      `/organizer/events/${eventBDraftId}/publish`,
      `/organizer/events/${eventAId}/cancel`,
      `/organizer/events/${eventAId}/check-in`,
    ];
    const visitor = request.agent(app);
    const visitorForm = await visitor.get('/login').expect(200);
    const visitorToken = csrfFrom(visitorForm.text);
    for (const path of operationPaths) {
      await visitor.post(path).set('Accept', 'text/html').type('form')
        .send({ _csrf: visitorToken, code: 'F06-UNKNOWN-TICKET-CODE' })
        .expect(303).expect('Location', '/login');
    }

    const participant = await login(app, 'participante@catraca.local', 'CatracaParticipante!2026');
    const participantForm = await participant.get('/login').expect(200);
    const participantToken = csrfFrom(participantForm.text);
    for (const path of operationPaths) {
      await participant.post(path).type('form')
        .send({ _csrf: participantToken, code: 'F06-UNKNOWN-TICKET-CODE' })
        .expect(403);
    }
    const state = await pool.query<{ status: string }>('SELECT status FROM events WHERE id = $1', [eventAId]);
    expect(state.rows).toEqual([{ status: 'published' }]);
  });

  it('rejects forged mutations without a valid CSRF token', async () => {
    const organizerA = await login(app, 'organizador-a@catraca.local', 'CatracaOrgA!2026');
    await organizerA.post(`/organizer/events/${eventAId}/cancel`).type('form').send({}).expect(403);
    const current = await pool.query<{ status: string }>('SELECT status FROM events WHERE id = $1', [eventAId]);
    expect(current.rows).toEqual([{ status: 'published' }]);
  });
});