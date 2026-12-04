import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool, pool } from '../../src/db/pool.js';
import { seedDemoUsers } from '../../src/db/seed.js';
import { PaymentWorker } from '../../src/modules/ticketing/application/payment-worker.js';
import { TicketingRepository } from '../../src/modules/ticketing/infrastructure/ticketing-repository.js';

type Agent = ReturnType<typeof request.agent>;

interface TicketRow {
  id: string;
  event_id: string;
  code: string;
  status: string;
  price_paid_cents: number;
}

interface EventForm {
  name: string;
  startsAt: string;
  venue: string;
  capacity: number;
  price: string;
}

const organizerAEmail = 'organizador-a@catraca.local';
const organizerAPassword = 'CatracaOrgA!2026';
const organizerBEmail = 'organizador-b@catraca.local';
const organizerBPassword = 'CatracaOrgB!2026';
const seededParticipantEmail = 'participante@catraca.local';
const seededParticipantPassword = 'CatracaParticipante!2026';
const quickApprovedCard = '4000000000000001';
const slowApprovedCard = '4000000000000003';
const slowDeclinedCard = '4000000000000004';
const runTag = randomUUID().slice(0, 8);
const participantEmail = `acceptance-${runTag}@example.test`;
const eventIds = new Set<string>();
const sessionIds = new Set<string>();
const capturedOutput: string[] = [];
const originalConsole = {
  error: console.error,
  info: console.info,
  log: console.log,
  warn: console.warn,
};

let server: Server | undefined;
let worker: PaymentWorker | undefined;
let baseUrl = '';
let partnerApiKey = '';
let participantId = '';
let outputCaptureStarted = false;

function captureOutput(method: 'error' | 'info' | 'log' | 'warn', args: unknown[]): void {
  capturedOutput.push(args.map((value) => (typeof value === 'string' ? value : inspect(value, { depth: null, colors: false }))).join(' '));
  originalConsole[method](...args);
}

function trackSession(response: request.Response): void {
  const cookies = response.headers['set-cookie'];
  for (const header of Array.isArray(cookies) ? cookies : cookies ? [cookies] : []) {
    const cookiePair = header.split(';', 1)[0] ?? '';
    if (!cookiePair.startsWith('catraca.sid=')) continue;
    const cookieValue = decodeURIComponent(cookiePair.slice('catraca.sid='.length));
    if (cookieValue.startsWith('s:')) {
      const sessionId = cookieValue.slice(2).split('.', 1)[0];
      if (sessionId) sessionIds.add(sessionId);
    }
  }
}

async function pageWithCsrf(agent: Agent, path: string): Promise<{ html: string; token: string }> {
  const response = await agent.get(path).set('Accept', 'text/html').expect(200);
  trackSession(response);
  const token = /name="_csrf" value="([^"]+)"/.exec(response.text)?.[1];
  if (!token) throw new Error(`CSRF token not found on ${path}`);
  return { html: response.text, token };
}

async function login(agent: Agent, email: string, password: string): Promise<void> {
  const { token } = await pageWithCsrf(agent, '/login');
  const response = await agent
    .post('/login')
    .type('form')
    .send({ _csrf: token, email, password })
    .expect(303);
  trackSession(response);
}

async function createEvent(agent: Agent, input: EventForm): Promise<string> {
  const { token } = await pageWithCsrf(agent, '/organizer/events/new');
  const response = await agent
    .post('/organizer/events')
    .type('form')
    .send({
      _csrf: token,
      name: input.name,
      startsAt: input.startsAt,
      venue: input.venue,
      capacity: String(input.capacity),
      price: input.price,
    })
    .expect(303);
  const eventId = /\/organizer\/events\/([0-9a-f-]+)/i.exec(response.headers.location ?? '')?.[1];
  if (!eventId) throw new Error(`Event creation did not redirect to its management URL: ${response.headers.location}`);
  eventIds.add(eventId);
  return eventId;
}

async function publishEvent(agent: Agent, eventId: string): Promise<void> {
  const { token } = await pageWithCsrf(agent, `/organizer/events/${eventId}`);
  await agent
    .post(`/organizer/events/${eventId}/publish`)
    .type('form')
    .send({ _csrf: token })
    .expect(303);
}

async function editEvent(agent: Agent, eventId: string, input: EventForm): Promise<request.Response> {
  const { token } = await pageWithCsrf(agent, `/organizer/events/${eventId}`);
  return agent
    .post(`/organizer/events/${eventId}/edit`)
    .type('form')
    .send({
      _csrf: token,
      name: input.name,
      startsAt: input.startsAt,
      venue: input.venue,
      capacity: String(input.capacity),
      price: input.price,
    });
}

async function checkIn(agent: Agent, eventId: string, code: string): Promise<string> {
  const { token } = await pageWithCsrf(agent, `/organizer/events/${eventId}`);
  const response = await agent
    .post(`/organizer/events/${eventId}/check-in`)
    .type('form')
    .send({ _csrf: token, code })
    .expect(200);
  return response.text;
}

async function partnerEvents(): Promise<Array<{
  id: string;
  name: string;
  startsAt: string;
  priceCents: number;
  availableSeats: number;
}>> {
  const response = await request(baseUrl)
    .get('/api/partner/events')
    .set('X-Api-Key', partnerApiKey)
    .expect(200);
  const events = response.body as Array<Record<string, unknown>>;
  for (const event of events) {
    expect(Object.keys(event).sort()).toEqual(['availableSeats', 'id', 'name', 'priceCents', 'startsAt']);
  }
  return events as Array<{
    id: string;
    name: string;
    startsAt: string;
    priceCents: number;
    availableSeats: number;
  }>;
}

async function partnerPurchase(eventId: string, buyerEmail: string, cardNumber: string): Promise<{
  ticketId: string;
  code: string;
  status: string;
}> {
  const response = await request(baseUrl)
    .post(`/api/partner/events/${eventId}/purchases`)
    .set('X-Api-Key', partnerApiKey)
    .send({ buyerEmail, cardNumber })
    .expect(202);
  expect(Object.keys(response.body as object).sort()).toEqual(['code', 'status', 'ticketId']);
  expect((response.body as { status: string }).status).toBe('pending');
  return response.body as { ticketId: string; code: string; status: string };
}

async function partnerTicket(ticketId: string): Promise<{
  ticketId: string;
  code: string;
  eventId: string;
  status: string;
  checkedIn: boolean;
}> {
  const response = await request(baseUrl)
    .get(`/api/partner/tickets/${ticketId}`)
    .set('X-Api-Key', partnerApiKey)
    .expect(200);
  expect(Object.keys(response.body as object).sort()).toEqual(['checkedIn', 'code', 'eventId', 'status', 'ticketId']);
  expect(response.body).not.toHaveProperty('buyerEmail');
  return response.body as { ticketId: string; code: string; eventId: string; status: string; checkedIn: boolean };
}

async function readTicket(ticketId: string): Promise<TicketRow> {
  const result = await pool.query<TicketRow>(
    'SELECT id, event_id, code, status, price_paid_cents FROM tickets WHERE id = $1',
    [ticketId],
  );
  const ticket = result.rows[0];
  if (!ticket) throw new Error(`Ticket ${ticketId} was not persisted`);
  return ticket;
}

async function readPaymentDueAt(ticketId: string): Promise<string> {
  const result = await pool.query<{ due_at: Date; created_at: Date }>(
    'SELECT due_at, created_at FROM payment_jobs WHERE ticket_id = $1',
    [ticketId],
  );
  const job = result.rows[0];
  if (!job) throw new Error(`Payment job for ticket ${ticketId} was not persisted`);
  const delayMs = job.due_at.getTime() - job.created_at.getTime();
  expect(delayMs).toBeGreaterThanOrEqual(34_900);
  expect(delayMs).toBeLessThanOrEqual(35_100);
  return job.due_at.toISOString();
}

async function waitForTicketStatus(ticketId: string, expected: string, timeoutMs: number): Promise<TicketRow> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const result = await pool.query<TicketRow>(
      'SELECT id, event_id, code, status, price_paid_cents FROM tickets WHERE id = $1',
      [ticketId],
    );
    const ticket = result.rows[0];
    if (ticket?.status === expected) return ticket;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const finalTicket = await readTicket(ticketId);
  throw new Error(`Timed out waiting for ticket ${ticketId} to become ${expected}; got ${finalTicket.status}`);
}

async function waitForDueAt(ticketId: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const result = await pool.query<{ due: boolean }>(
      'SELECT clock_timestamp() >= due_at AS due FROM payment_jobs WHERE ticket_id = $1',
      [ticketId],
    );
    if (result.rows[0]?.due) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Payment job for ticket ${ticketId} did not reach its persisted due_at in time`);
}

async function waitForElapsed(startedAt: number, elapsedMs: number): Promise<void> {
  while (Date.now() - startedAt < elapsedMs) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, elapsedMs - (Date.now() - startedAt))));
  }
}

async function ticketByCode(code: string): Promise<TicketRow> {
  const result = await pool.query<TicketRow>(
    'SELECT id, event_id, code, status, price_paid_cents FROM tickets WHERE code = $1',
    [code],
  );
  const ticket = result.rows[0];
  if (!ticket) throw new Error(`Ticket code ${code} was not persisted`);
  return ticket;
}

async function assertDashboard(
  agent: Agent,
  eventId: string,
  expected: { confirmed: number; pending: number; checkIns: number; seats: number; revenue: string; refunded: number },
): Promise<void> {
  const response = await agent.get(`/organizer/events/${eventId}`).set('Accept', 'text/html').expect(200);
  const metrics = Object.fromEntries(
    [...response.text.matchAll(/<dt>([^<]+)<\/dt><dd>([\s\S]*?)<\/dd>/g)].map((match) => [match[1]!, match[2]!]),
  );
  expect(metrics).toMatchObject({
    Confirmados: String(expected.confirmed),
    Pendentes: String(expected.pending),
    'Check-ins': String(expected.checkIns),
    'Vagas disponíveis': String(expected.seats),
    Estornados: String(expected.refunded),
  });
  expect(metrics['Receita']?.replace(/(?:&nbsp;|&#160;|\s)/g, '')).toBe(`R$${expected.revenue}`);
}

async function closeServer(target: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    target.close((error) => (error ? reject(error) : resolve()));
  });
}

async function cleanCreatedRecords(): Promise<void> {
  const ids = [...eventIds];
  if (ids.length > 0) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = ANY($1::uuid[]))',
        [ids],
      );
      await client.query('DELETE FROM tickets WHERE event_id = ANY($1::uuid[])', [ids]);
      await client.query('DELETE FROM events WHERE id = ANY($1::uuid[])', [ids]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  if (sessionIds.size > 0) {
    await pool.query('DELETE FROM sessions WHERE sid = ANY($1::text[])', [[...sessionIds]]);
  }
  await pool.query('DELETE FROM users WHERE email = $1 AND role = \'participant\'', [participantEmail]);
}

describe('full product acceptance flow', () => {
  beforeAll(async () => {
    await runMigrations(pool);
    await seedDemoUsers(pool);
    await seedDemoUsers(pool);
    const config = loadConfig();
    partnerApiKey = config.partnerApiKey;

    console.error = (...args: unknown[]) => captureOutput('error', args);
    console.info = (...args: unknown[]) => captureOutput('info', args);
    console.log = (...args: unknown[]) => captureOutput('log', args);
    console.warn = (...args: unknown[]) => captureOutput('warn', args);
    outputCaptureStarted = true;

    worker = new PaymentWorker(new TicketingRepository(pool));
    worker.start();

    server = createServer(createApp({ config, database: pool }));
    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject);
      server!.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 20_000);

  afterAll(async () => {
    const failures: unknown[] = [];
    try {
      await worker?.stop();
    } catch (error) {
      failures.push(error);
    }
    try {
      if (server?.listening) await closeServer(server);
    } catch (error) {
      failures.push(error);
    }
    try {
      await cleanCreatedRecords();
    } catch (error) {
      failures.push(error);
    }
    try {
      await closePool();
    } catch (error) {
      failures.push(error);
    }
    if (outputCaptureStarted) {
      console.error = originalConsole.error;
      console.info = originalConsole.info;
      console.log = originalConsole.log;
      console.warn = originalConsole.warn;
    }
    if (failures.length > 0) throw failures[0];
  }, 20_000);

  it('proves evaluator steps 2–16 through PostgreSQL, production HTTP routes, sessions, and the default worker', async () => {
    expect((await request(baseUrl).get('/health').expect(200)).body).toEqual({ status: 'ok' });
    const organizerA = request.agent(baseUrl);
    const organizerB = request.agent(baseUrl);
    const participant = request.agent(baseUrl);
    const visitor = request.agent(baseUrl);
    const seededParticipant = request.agent(baseUrl);
    await login(organizerA, organizerAEmail, organizerAPassword);

    // Steps 2–4: private draft, past-date rejection, publication and public listing.
    const event1 = await createEvent(organizerA, {
      name: `Acceptance E1 ${runTag}`,
      startsAt: new Date(Date.now() + 45 * 24 * 60 * 60 * 1_000).toISOString(),
      venue: 'Acceptance Hall',
      capacity: 2,
      price: '100.00',
    });
    const event1Page = `/organizer/events/${event1}`;
    const draftListing = await request(baseUrl).get('/').expect(200);
    expect(draftListing.text).not.toContain(`Acceptance E1 ${runTag}`);
    expect((await partnerEvents()).some((event) => event.id === event1)).toBe(false);

    const createToken = (await pageWithCsrf(organizerA, '/organizer/events/new')).token;
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString();
    const invalidDate = await organizerA
      .post('/organizer/events')
      .type('form')
      .send({ _csrf: createToken, name: `Past ${runTag}`, startsAt: yesterday, venue: 'Acceptance Hall', capacity: '1', price: '10.00' })
      .expect(422);
    expect(invalidDate.text).toContain('Start date must be in the future.');

    await publishEvent(organizerA, event1);
    const publishedPage = await request(baseUrl).get('/').expect(200);
    expect(publishedPage.text).toContain(`Acceptance E1 ${runTag}`);
    const listingE1 = (await partnerEvents()).find((event) => event.id === event1);
    expect(listingE1).toMatchObject({ name: `Acceptance E1 ${runTag}`, priceCents: 10_000, availableSeats: 2 });

    // Step 5: public participant signup/login and storefront purchase settles on the standard quick schedule.
    const signup = await pageWithCsrf(participant, '/participants/new');
    const signupResponse = await participant
      .post('/participants')
      .type('form')
      .send({ _csrf: signup.token, name: `Acceptance Participant ${runTag}`, email: participantEmail, password: 'AcceptancePassword!2026' })
      .expect(303);
    trackSession(signupResponse);
    const participantRecord = await pool.query<{ id: string; role: string }>(
      'SELECT id, role FROM users WHERE email = $1 AND role = \'participant\'',
      [participantEmail],
    );
    expect(participantRecord.rows).toHaveLength(1);
    expect(participantRecord.rows[0]?.role).toBe('participant');
    participantId = participantRecord.rows[0]?.id ?? '';
    expect(participantId).not.toBe('');

    const signupTicketsPage = await pageWithCsrf(participant, '/my/tickets');
    const logoutResponse = await participant
      .post('/logout')
      .type('form')
      .send({ _csrf: signupTicketsPage.token })
      .expect(303);
    trackSession(logoutResponse);
    await login(participant, participantEmail, 'AcceptancePassword!2026');

    const purchasePage = await pageWithCsrf(participant, `/events/${event1}/purchases/new`);
    const startedQuickPurchaseAt = Date.now();
    const storefrontPurchaseResponse = await participant
      .post(`/events/${event1}/purchases`)
      .type('form')
      .send({ _csrf: purchasePage.token, cardNumber: quickApprovedCard })
      .expect(303);
    expect(Date.now() - startedQuickPurchaseAt).toBeLessThan(2_000);
    const storefrontTicketId = /\/purchases\/([0-9a-f-]+)/i.exec(storefrontPurchaseResponse.headers.location ?? '')?.[1];
    if (!storefrontTicketId) throw new Error('Storefront purchase did not redirect to the created ticket');
    const storefrontTicketPending = await readTicket(storefrontTicketId);
    expect(storefrontTicketPending.status).toBe('pending');
    expect(storefrontTicketPending.price_paid_cents).toBe(10_000);
    const pendingStorefrontPage = await participant.get(storefrontPurchaseResponse.headers.location!).expect(200);
    expect(pendingStorefrontPage.text).toContain('pendente');
    expect(pendingStorefrontPage.text).toContain(storefrontTicketPending.code);
    const storefrontJob = await pool.query<{ due_at: Date; created_at: Date }>(
      'SELECT due_at, created_at FROM payment_jobs WHERE ticket_id = $1',
      [storefrontTicketId],
    );
    expect(storefrontJob.rows[0]!.due_at.getTime() - storefrontJob.rows[0]!.created_at.getTime()).toBeGreaterThanOrEqual(2_400);
    expect(storefrontJob.rows[0]!.due_at.getTime() - storefrontJob.rows[0]!.created_at.getTime()).toBeLessThanOrEqual(2_600);
    const storefrontTicket = await waitForTicketStatus(storefrontTicketId, 'confirmed', 5_000);
    const code1 = storefrontTicket.code;
    const participantTickets = await participant.get('/my/tickets').set('Accept', 'text/html').expect(200);
    expect(participantTickets.text).toContain(`Acceptance E1 ${runTag}`);
    expect(participantTickets.text).toContain(code1);
    expect(participantTickets.text).toContain('confirmado');

    // Steps 6–8: slow API decline occupies the final seat, blocks both channels, then releases it naturally.
    const slowDecline = await partnerPurchase(event1, `slow-${runTag}@example.test`, slowDeclinedCard);
    expect(slowDecline.status).toBe('pending');
    const slowDeclineTicket = await readTicket(slowDecline.ticketId);
    expect(slowDeclineTicket.status).toBe('pending');
    expect(await partnerTicket(slowDecline.ticketId)).toMatchObject({ status: 'pending', checkedIn: false });
    const slowDeclineDueAt = await readPaymentDueAt(slowDecline.ticketId);
    expect((await partnerEvents()).find((event) => event.id === event1)?.availableSeats).toBe(0);

    const fullStorefrontListing = await request(baseUrl).get('/').expect(200);
    expect(fullStorefrontListing.text).toContain(`Acceptance E1 ${runTag}`);
    expect(fullStorefrontListing.text).toContain('Ingressos esgotados');
    const staleStorefrontAttempt = await participant
      .post(`/events/${event1}/purchases`)
      .type('form')
      .send({ _csrf: purchasePage.token, cardNumber: quickApprovedCard })
      .expect(409);
    expect(staleStorefrontAttempt.text).toContain('Ingressos esgotados');
    const soldOutPartnerAttempt = await request(baseUrl)
      .post(`/api/partner/events/${event1}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: `soldout-${runTag}@example.test`, cardNumber: quickApprovedCard })
      .expect(409);
    expect(soldOutPartnerAttempt.body).toEqual({ error: 'sold_out' });
    const stillPendingBeforeSlowDue = await pool.query<{ pending: boolean }>(
      `SELECT t.status = 'pending' AND clock_timestamp() < j.due_at AS pending
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id WHERE t.id = $1`,
      [slowDecline.ticketId],
    );
    expect(stillPendingBeforeSlowDue.rows[0]?.pending).toBe(true);

    await waitForTicketStatus(slowDecline.ticketId, 'declined', 42_000);
    await waitForDueAt(slowDecline.ticketId, 1_000);
    expect(await partnerTicket(slowDecline.ticketId)).toMatchObject({ status: 'declined', checkedIn: false });
    expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(slowDeclineDueAt));
    expect((await partnerEvents()).find((event) => event.id === event1)?.availableSeats).toBe(1);
    const ticket3 = await partnerPurchase(event1, `ticket3-${runTag}@example.test`, quickApprovedCard);
    const ticket3Persisted = await waitForTicketStatus(ticket3.ticketId, 'confirmed', 5_000);
    expect(ticket3Persisted.price_paid_cents).toBe(10_000);
    expect(await partnerTicket(ticket3.ticketId)).toMatchObject({ status: 'confirmed', checkedIn: false });

    // Step 9: reject capacity below occupancy, then apply new capacity/price and freeze the new price.
    const existingTerms: EventForm = {
      name: `Acceptance E1 ${runTag}`,
      startsAt: new Date(Date.now() + 45 * 24 * 60 * 60 * 1_000).toISOString(),
      venue: 'Acceptance Hall',
      capacity: 1,
      price: '100.00',
    };
    const rejectedCapacity = await editEvent(organizerA, event1, existingTerms);
    expect(rejectedCapacity.status).toBe(409);
    expect(rejectedCapacity.text).toContain('Capacity cannot be lower than current occupancy.');
    const eventAfterRejectedEdit = await pool.query<{ capacity: number; price_cents: number }>(
      'SELECT capacity, price_cents FROM events WHERE id = $1',
      [event1],
    );
    expect(eventAfterRejectedEdit.rows[0]).toEqual({ capacity: 2, price_cents: 10_000 });

    const acceptedEdit = await editEvent(organizerA, event1, { ...existingTerms, capacity: 3, price: '150.00' });
    expect(acceptedEdit.status).toBe(303);
    const ticket4 = await partnerPurchase(event1, `ticket4-${runTag}@example.test`, quickApprovedCard);
    const ticket4Persisted = await waitForTicketStatus(ticket4.ticketId, 'confirmed', 5_000);
    expect(ticket4Persisted.price_paid_cents).toBe(15_000);
    expect(await partnerTicket(ticket4.ticketId)).toMatchObject({ status: 'confirmed', checkedIn: false });
    expect((await readTicket(storefrontTicketId)).price_paid_cents).toBe(10_000);
    expect((await readTicket(ticket3.ticketId)).price_paid_cents).toBe(10_000);
    await assertDashboard(organizerA, event1, {
      confirmed: 3,
      pending: 0,
      checkIns: 0,
      seats: 0,
      revenue: '350,00',
      refunded: 0,
    });

    // Step 10: check-in messages and panel reflect the confirmed ticket exactly once.
    expect(await checkIn(organizerA, event1, code1)).toContain('Entrada liberada');
    expect(await checkIn(organizerA, event1, code1)).toContain('Ingresso já utilizado');
    expect(await checkIn(organizerA, event1, slowDecline.code)).toContain('Ingresso não confirmado');
    expect(await checkIn(organizerA, event1, 'ZZZZZZZZ')).toContain('Ingresso inválido para este evento');
    await assertDashboard(organizerA, event1, {
      confirmed: 3,
      pending: 0,
      checkIns: 1,
      seats: 0,
      revenue: '350,00',
      refunded: 0,
    });

    // Step 11: organizer, participant and visitor privacy; E2 belongs to organizer B.
    await login(organizerB, organizerBEmail, organizerBPassword);
    const organizerBListBeforeE2 = await organizerB.get('/organizer/events').set('Accept', 'text/html').expect(200);
    expect(organizerBListBeforeE2.text).not.toContain(`Acceptance E1 ${runTag}`);
    const foreignOrganizerPage = await organizerB.get(event1Page).set('Accept', 'text/html').expect(404);
    expect(foreignOrganizerPage.text).not.toContain(`Acceptance E1 ${runTag}`);
    const participantOrganizerPage = await participant.get(event1Page).set('Accept', 'text/html');
    expect([401, 403, 303]).toContain(participantOrganizerPage.status);
    expect(participantOrganizerPage.text).not.toContain(`Acceptance E1 ${runTag}`);
    await login(seededParticipant, seededParticipantEmail, seededParticipantPassword);
    const seededParticipantOrganizerPage = await seededParticipant.get(event1Page).set('Accept', 'text/html');
    expect([401, 403, 303]).toContain(seededParticipantOrganizerPage.status);
    expect(seededParticipantOrganizerPage.text).not.toContain(`Acceptance E1 ${runTag}`);
    const seededTicketsPage = await pageWithCsrf(seededParticipant, '/my/tickets');
    const seededLogout = await seededParticipant
      .post('/logout')
      .type('form')
      .send({ _csrf: seededTicketsPage.token })
      .expect(303);
    trackSession(seededLogout);
    const loggedOutParticipantOrganizerPage = await seededParticipant.get(event1Page).set('Accept', 'text/html');
    expect([401, 403, 303]).toContain(loggedOutParticipantOrganizerPage.status);
    expect(loggedOutParticipantOrganizerPage.text).not.toContain(`Acceptance E1 ${runTag}`);
    const visitorOrganizerPage = await visitor.get(event1Page).set('Accept', 'text/html');
    expect([401, 403, 303]).toContain(visitorOrganizerPage.status);
    expect(visitorOrganizerPage.text).not.toContain(`Acceptance E1 ${runTag}`);

    const event2 = await createEvent(organizerB, {
      name: `Acceptance E2 ${runTag}`,
      startsAt: new Date(Date.now() + 45 * 24 * 60 * 60 * 1_000).toISOString(),
      venue: 'Second Hall',
      capacity: 1,
      price: '20.00',
    });
    await publishEvent(organizerB, event2);
    const event2Listing = (await partnerEvents()).find((event) => event.id === event2);
    expect(event2Listing).toMatchObject({ priceCents: 2_000, availableSeats: 1 });
    const ticketE2 = await partnerPurchase(event2, `event2-${runTag}@example.test`, quickApprovedCard);
    expect(ticketE2.status).toBe('pending');
    expect((await partnerTicket(ticketE2.ticketId)).code).toBe(ticketE2.code);
    await waitForTicketStatus(ticketE2.ticketId, 'confirmed', 5_000);
    expect(await ticketByCode(ticketE2.code)).toMatchObject({ event_id: event2, status: 'confirmed' });
    expect(await checkIn(organizerA, event1, ticketE2.code)).toContain('Ingresso inválido para este evento');
    const organizerBList = await organizerB.get('/organizer/events').set('Accept', 'text/html').expect(200);
    expect(organizerBList.text).toContain(`Acceptance E2 ${runTag}`);
    expect(organizerBList.text).not.toContain(`Acceptance E1 ${runTag}`);
    const participantListAfterE2 = await participant.get('/my/tickets').set('Accept', 'text/html').expect(200);
    expect(participantListAfterE2.text).toContain(`Acceptance E1 ${runTag}`);
    expect(participantListAfterE2.text).not.toContain(`Acceptance E2 ${runTag}`);
    const organizerAList = await organizerA.get('/organizer/events').set('Accept', 'text/html').expect(200);
    expect(organizerAList.text).toContain(`Acceptance E1 ${runTag}`);
    expect(organizerAList.text).not.toContain(`Acceptance E2 ${runTag}`);

    // Steps 12–14: a real 35-second job and a quick approval, followed by cancellation and late-result no-op.
    const event3 = await createEvent(organizerA, {
      name: `Acceptance E3 ${runTag}`,
      startsAt: new Date(Date.now() + 45 * 24 * 60 * 60 * 1_000).toISOString(),
      venue: 'Cancellation Hall',
      capacity: 5,
      price: '50.00',
    });
    await publishEvent(organizerA, event3);
    const ticket5StartedAt = Date.now();
    const ticket5 = await partnerPurchase(event3, `slow-approval-${runTag}@example.test`, slowApprovedCard);
    expect(ticket5.status).toBe('pending');
    expect((await readTicket(ticket5.ticketId)).status).toBe('pending');
    const ticket5DueAt = await readPaymentDueAt(ticket5.ticketId);
    const ticket6 = await partnerPurchase(event3, `quick-approval-${runTag}@example.test`, quickApprovedCard);
    const ticket6Persisted = await waitForTicketStatus(ticket6.ticketId, 'confirmed', 5_000);
    expect(ticket6Persisted.status).toBe('confirmed');
    expect(Date.now() - ticket5StartedAt).toBeLessThan(30_000);
    const cancelToken = (await pageWithCsrf(organizerA, `/organizer/events/${event3}`)).token;
    await organizerA
      .post(`/organizer/events/${event3}/cancel`)
      .type('form')
      .send({ _csrf: cancelToken })
      .expect(303);
    expect((await waitForTicketStatus(ticket5.ticketId, 'cancelled', 10_000)).status).toBe('cancelled');
    expect((await waitForTicketStatus(ticket6.ticketId, 'refunded', 10_000)).status).toBe('refunded');
    expect(await partnerTicket(ticket5.ticketId)).toMatchObject({ status: 'cancelled', checkedIn: false });
    expect(await partnerTicket(ticket6.ticketId)).toMatchObject({ status: 'refunded', checkedIn: false });
    expect((await partnerEvents()).some((event) => event.id === event3)).toBe(false);
    const cancelledStorefrontListing = await request(baseUrl).get('/').expect(200);
    expect(cancelledStorefrontListing.text).not.toContain(`Acceptance E3 ${runTag}`);
    const cancelledPurchase = await request(baseUrl)
      .post(`/api/partner/events/${event3}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: `cancelled-${runTag}@example.test`, cardNumber: quickApprovedCard })
      .expect(404);
    expect(cancelledPurchase.body).toEqual({ error: 'event_not_available' });
    const cancelledStorefrontGet = await participant.get(`/events/${event3}/purchases/new`).expect(404);
    expect(cancelledStorefrontGet.text).not.toContain(`Acceptance E3 ${runTag}`);
    const cancelledStorefrontPost = await participant
      .post(`/events/${event3}/purchases`)
      .type('form')
      .send({ _csrf: purchasePage.token, cardNumber: quickApprovedCard })
      .expect(404);
    expect(cancelledStorefrontPost.text).not.toContain(`Acceptance E3 ${runTag}`);
    const cancelledEdit = await editEvent(organizerA, event3, {
      name: `Acceptance E3 ${runTag}`,
      startsAt: new Date(Date.now() + 45 * 24 * 60 * 60 * 1_000).toISOString(),
      venue: 'Cancellation Hall',
      capacity: 6,
      price: '50.00',
    });
    expect(cancelledEdit.status).toBe(409);
    expect(await checkIn(organizerA, event3, 'ZZZZZZZZ')).toContain('Ingresso inválido para este evento');
    expect(await checkIn(organizerA, event3, ticket6.code)).toContain('Evento cancelado');
    await assertDashboard(organizerA, event3, {
      confirmed: 0,
      pending: 0,
      checkIns: 0,
      seats: 0,
      revenue: '0,00',
      refunded: 1,
    });
    await waitForDueAt(ticket5.ticketId, 42_000);
    await waitForElapsed(ticket5StartedAt, 45_000);
    expect(Date.now() - ticket5StartedAt).toBeGreaterThanOrEqual(45_000);
    expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(ticket5DueAt));
    expect((await readTicket(ticket5.ticketId)).status).toBe('cancelled');
    expect((await partnerTicket(ticket5.ticketId)).status).toBe('cancelled');

    // Step 15: two fresh capacity-five events, 30 real simultaneous partner HTTP purchases each.
    for (const eventNumber of [4, 5]) {
      const eventId = await createEvent(organizerA, {
        name: `Acceptance E${eventNumber} ${runTag}`,
        startsAt: new Date(Date.now() + 45 * 24 * 60 * 60 * 1_000).toISOString(),
        venue: 'Concurrency Hall',
        capacity: 5,
        price: '10.00',
      });
      await publishEvent(organizerA, eventId);
      const responses = await Promise.all(
        Array.from({ length: 30 }, (_, index) =>
          request(baseUrl)
            .post(`/api/partner/events/${eventId}/purchases`)
            .set('X-Api-Key', partnerApiKey)
            .send({ buyerEmail: `load-${eventNumber}-${index}-${runTag}@example.test`, cardNumber: quickApprovedCard }),
        ),
      );
      const statusCounts = responses.reduce<Record<number, number>>((counts, response) => {
        counts[response.status] = (counts[response.status] ?? 0) + 1;
        return counts;
      }, {});
      expect(statusCounts).toEqual({ 202: 5, 409: 25 });
      expect(responses.filter((response) => response.status >= 500)).toHaveLength(0);
      expect(responses).toHaveLength(30);

      const acceptedTicketIds = responses
        .filter((response) => response.status === 202)
        .map((response) => (response.body as { ticketId: string }).ticketId);
      await Promise.all(acceptedTicketIds.map((ticketId) => waitForTicketStatus(ticketId, 'confirmed', 5_000)));
      const persistedCount = await pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM tickets WHERE event_id = $1 AND status IN ('pending', 'confirmed')",
        [eventId],
      );
      expect(Number(persistedCount.rows[0]?.count)).toBe(5);
      await assertDashboard(organizerA, eventId, {
        confirmed: 5,
        pending: 0,
        checkIns: 0,
        seats: 0,
        revenue: '50,00',
        refunded: 0,
      });
    }

    // Step 16: auth precedes parsing on all three routes; invalid purchase and missing ticket keep contract errors.
    const existingTicket = ticket3.ticketId;
    for (const key of [undefined, 'invalid-acceptance-key']) {
      const eventList = request(baseUrl).get('/api/partner/events');
      const purchase = request(baseUrl)
        .post(`/api/partner/events/${event1}/purchases`)
        .set('Content-Type', 'application/json')
        .send('{"broken":');
      const ticketLookup = request(baseUrl).get(`/api/partner/tickets/${existingTicket}`);
      if (key !== undefined) {
        eventList.set('X-Api-Key', key);
        purchase.set('X-Api-Key', key);
        ticketLookup.set('X-Api-Key', key);
      }
      expect((await eventList.expect(401)).body).toEqual({ error: 'unauthorized' });
      expect((await purchase.expect(401)).body).toEqual({ error: 'unauthorized' });
      expect((await ticketLookup.expect(401)).body).toEqual({ error: 'unauthorized' });
    }

    const invalidCardEmail = `invalid-card-${runTag}@example.test`;
    const invalidCard = await request(baseUrl)
      .post(`/api/partner/events/${event1}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: invalidCardEmail, cardNumber: '123' })
      .expect(422);
    expect(invalidCard.body).toEqual({ error: 'invalid_request' });

    const invalidUnavailableEmail = `invalid-unavailable-${runTag}@example.test`;
    const invalidUnavailablePurchase = await request(baseUrl)
      .post(`/api/partner/events/${event3}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: invalidUnavailableEmail, cardNumber: '123' })
      .expect(422);
    expect(invalidUnavailablePurchase.body).toEqual({ error: 'invalid_request' });
    const invalidPurchasePersistence = await pool.query<{ ticket_count: string; job_count: string }>(
      `SELECT count(DISTINCT t.id)::text AS ticket_count, count(j.id)::text AS job_count
       FROM tickets t LEFT JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.buyer_email = ANY($1::text[])`,
      [[invalidCardEmail, invalidUnavailableEmail]],
    );
    expect(invalidPurchasePersistence.rows[0]).toEqual({ ticket_count: '0', job_count: '0' });
    const missingTicket = await request(baseUrl)
      .get('/api/partner/tickets/00000000-0000-4000-8000-000000000001')
      .set('X-Api-Key', partnerApiKey)
      .expect(404);
    expect(missingTicket.body).toEqual({ error: 'ticket_not_found' });

    const ticketSchema = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name IN ('tickets', 'payment_jobs')
       AND lower(column_name) IN ('cardnumber', 'card_number', 'pan')`,
    );
    expect(ticketSchema.rows).toHaveLength(0);
    const persistedJobs = await pool.query<{ job: Record<string, unknown> }>(
      `SELECT to_jsonb(j) AS job FROM payment_jobs j
       JOIN tickets t ON t.id = j.ticket_id
       WHERE t.event_id = ANY($1::uuid[])`,
      [[event1, event2, event3]],
    );
    for (const { job } of persistedJobs.rows) {
      expect(Object.keys(job).some((key) => /card|pan/i.test(key))).toBe(false);
      const serializedJob = JSON.stringify(job);
      for (const cardNumber of [quickApprovedCard, slowApprovedCard, slowDeclinedCard]) {
        expect(serializedJob).not.toContain(cardNumber);
        // UUIDs are generated independently of the card and can contain its last four digits.
        const withoutIds = serializedJob.replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, '<uuid>');
        expect(withoutIds).not.toContain(cardNumber.slice(-4));
      }
    }
    for (const cardNumber of [quickApprovedCard, slowApprovedCard, slowDeclinedCard]) {
      expect(capturedOutput.join('\n')).not.toContain(cardNumber);
      expect(capturedOutput.join('\n')).not.toContain(cardNumber.slice(-4));
    }
    expect(JSON.stringify(invalidCard.body)).not.toContain(quickApprovedCard);
    expect(JSON.stringify(ticketE2)).not.toContain(`event2-${runTag}@example.test`);
  }, 180_000);
});