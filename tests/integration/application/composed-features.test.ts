import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/app.js';
import type { AppConfig } from '../../../src/config.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';

const partnerApiKey = 'integration-composition-partner-key';
const config: AppConfig = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://catraca:catraca@localhost:5432/catraca',
  sessionSecret: 'integration-composition-session-secret-32-chars',
  partnerApiKey,
  nodeEnv: 'test',
  port: 3000,
  host: '127.0.0.1',
  cookieSecure: false,
  trustProxy: false,
};

let organizerId: string;
let participantId: string | undefined;
const eventIds: string[] = [];

function csrfFrom(html: string): string {
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
  if (!token) throw new Error('Expected a CSRF token in the form');
  return token;
}

function createTestApp(): express.Express {
  return createApp({ config, database: pool });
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

async function createPublishedEvent(name: string): Promise<string> {
  const events = new EventsService(new EventsRepository(pool));
  const draft = await events.createDraft({ id: organizerId, role: 'organizer' }, {
    name,
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    venue: 'Composition Hall',
    capacity: 2,
    priceCents: 10_000,
  });
  await events.publish({ id: organizerId, role: 'organizer' }, draft.id);
  eventIds.push(draft.id);
  return draft.id;
}

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
  const organizer = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1 AND role = \'organizer\'',
    ['organizador-a@catraca.local'],
  );
  organizerId = organizer.rows[0]!.id;
});

afterAll(async () => {
  if (eventIds.length > 0) {
    await pool.query(
      'DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = ANY($1::uuid[]))',
      [eventIds],
    );
    await pool.query('DELETE FROM tickets WHERE event_id = ANY($1::uuid[])', [eventIds]);
    await pool.query('DELETE FROM events WHERE id = ANY($1::uuid[])', [eventIds]);
  }
  const sessionUserIds = [organizerId, participantId].filter((id): id is string => Boolean(id));
  if (sessionUserIds.length > 0) {
    await pool.query("DELETE FROM sessions WHERE sess->>'userId' = ANY($1::text[])", [sessionUserIds]);
  }
  if (participantId) {
    await pool.query('DELETE FROM users WHERE id = $1', [participantId]);
  }
  await closePool();
});

describe('integrated F04/F05/F06 application composition', () => {
  it('shares published events, sales, check-in, and cancellation across all three routes', async () => {
    const app = createTestApp();
    const eventName = `Integrated-wave4-${randomUUID()}`;
    const eventId = await createPublishedEvent(eventName);
    const participantEmail = `integration-${randomUUID()}@example.test`;

    const visitorCatalog = await request(app).get('/').set('Accept', 'text/html').expect(200);
    expect(visitorCatalog.text).toContain(eventName);
    await request(app).get('/api/partner/events').expect(401).expect({ error: 'unauthorized' });

    const participant = request.agent(app);
    const registration = await participant.get('/participants/new').expect(200);
    await participant.post('/participants').type('form').send({
      _csrf: csrfFrom(registration.text),
      name: 'Integrated Participant',
      email: participantEmail,
      password: 'IntegratedParticipant!2026',
    }).expect(303);
    const participantRecord = await pool.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1 AND role = \'participant\'',
      [participantEmail],
    );
    participantId = participantRecord.rows[0]!.id;
    const loginPage = await participant.get('/login').expect(200);
    await participant.post('/login').type('form').send({
      _csrf: csrfFrom(loginPage.text),
      email: participantEmail,
      password: 'IntegratedParticipant!2026',
    }).expect(303);

    const partnerList = await request(app).get('/api/partner/events')
      .set('X-Api-Key', partnerApiKey).expect(200);
    expect(partnerList.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: eventId, name: eventName, priceCents: 10_000, availableSeats: 2 }),
    ]));

    const partnerPurchase = await request(app).post(`/api/partner/events/${eventId}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: participantEmail, cardNumber: '4000000000000001' })
      .expect(202);
    expect(partnerPurchase.body).toMatchObject({ status: 'pending' });

    const purchaseForm = await participant.get(`/events/${eventId}/purchases/new`).expect(200);
    const storefrontPurchase = await participant.post(`/events/${eventId}/purchases`)
      .type('form')
      .send({ _csrf: csrfFrom(purchaseForm.text), cardNumber: '4000000000000001' })
      .expect(303);
    const storefrontTicketId = storefrontPurchase.headers.location.split('/').at(-1)!;
    const fullList = await request(app).get('/api/partner/events')
      .set('X-Api-Key', partnerApiKey).expect(200);
    expect(fullList.body.find((event: { id: string }) => event.id === eventId).availableSeats).toBe(0);

    const repository = new TicketingRepository(pool);
    const worker = new PaymentWorker(repository, { eventIdFilter: eventId });
    await vi.waitFor(async () => {
      await worker.processDueJobs(eventId);
      const settled = await pool.query<{ status: string }>(
        'SELECT status FROM tickets WHERE event_id = $1 ORDER BY created_at ASC',
        [eventId],
      );
      expect(settled.rows).toHaveLength(2);
      expect(settled.rows.every((ticket) => ticket.status !== 'pending')).toBe(true);
    }, { interval: 100, timeout: 12_000 });

    const partnerTicketId = partnerPurchase.body.ticketId as string;
    const partnerTicket = await request(app).get(`/api/partner/tickets/${partnerTicketId}`)
      .set('X-Api-Key', partnerApiKey).expect(200);
    expect(partnerTicket.body).toMatchObject({ status: 'confirmed', checkedIn: false });
    const storefrontTicket = await request(app).get(`/api/partner/tickets/${storefrontTicketId}`)
      .set('X-Api-Key', partnerApiKey).expect(200);
    expect(storefrontTicket.body).toMatchObject({ status: 'confirmed', checkedIn: false });

    const myTickets = await participant.get('/my/tickets').expect(200);
    expect(myTickets.text).toContain(storefrontTicket.body.code);
    expect(myTickets.text).not.toContain(partnerTicket.body.code);

    const organizer = await login(app, 'organizador-a@catraca.local', 'CatracaOrgA!2026');
    const management = await organizer.get(`/organizer/events/${eventId}`).expect(200);
    expect(management.text).toContain('<dt>Confirmados</dt><dd>2</dd>');
    expect(management.text).toContain('<dt>Vagas disponíveis</dt><dd>0</dd>');
    expect(management.text).toMatch(/<dt>Receita<\/dt><dd>R\$\s*200,00<\/dd>/);

    const checkIn = await organizer.post(`/organizer/events/${eventId}/check-in`).type('form').send({
      _csrf: csrfFrom(management.text),
      code: partnerTicket.body.code,
    }).expect(200);
    expect(checkIn.text).toContain('Entrada liberada');
    const checkedInTicket = await request(app).get(`/api/partner/tickets/${partnerTicketId}`)
      .set('X-Api-Key', partnerApiKey).expect(200);
    expect(checkedInTicket.body).toMatchObject({ status: 'confirmed', checkedIn: true });

    await organizer.post(`/organizer/events/${eventId}/cancel`).type('form').send({
      _csrf: csrfFrom(checkIn.text),
    }).expect(303);
    const afterCancellation = await request(app).get('/api/partner/events')
      .set('X-Api-Key', partnerApiKey).expect(200);
    expect(afterCancellation.body.some((event: { id: string }) => event.id === eventId)).toBe(false);
    await request(app).post(`/api/partner/events/${eventId}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: participantEmail, cardNumber: '4000000000000001' })
      .expect(404, { error: 'event_not_available' });
    const refundedTicket = await request(app).get(`/api/partner/tickets/${partnerTicketId}`)
      .set('X-Api-Key', partnerApiKey).expect(200);
    expect(refundedTicket.body).toMatchObject({ status: 'refunded', checkedIn: true });
    expect((await participant.get('/my/tickets').expect(200)).text).toContain('estornado');

    const cancelledDashboard = await organizer.get(`/organizer/events/${eventId}`).expect(200);
    expect(cancelledDashboard.text).toContain('<dt>Confirmados</dt><dd>0</dd>');
    expect(cancelledDashboard.text).toContain('<dt>Pendentes</dt><dd>0</dd>');
    expect(cancelledDashboard.text).toContain('<dt>Check-ins</dt><dd>0</dd>');
    expect(cancelledDashboard.text).toContain('<dt>Vagas disponíveis</dt><dd>0</dd>');
    expect(cancelledDashboard.text).toMatch(/<dt>Receita<\/dt><dd>R\$\s*0,00<\/dd>/);
    expect(cancelledDashboard.text).toContain('<dt>Estornados</dt><dd>2</dd>');
  }, 20_000);
});