import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';

let browser: Browser;
let server: Server;
let baseUrl: string;
let eventId: string;
let eventBId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
let eventBDraftId: string;
const eventName = `F06-browser-operations-${Date.now()}`;
const eventBName = `F06-browser-owner-B-${Date.now()}`;
const eventBDraftName = `F06-browser-owner-B-draft-${Date.now()}`;
const eventIds: string[] = [];

async function listen(): Promise<void> {
  const nextServer = createServer(createApp());
  await new Promise<void>((resolve, reject) => {
    nextServer.once('error', reject);
    nextServer.listen(0, '127.0.0.1', resolve);
  });
  const address = nextServer.address();
  if (!address || typeof address === 'string') throw new Error('Organizer browser server did not bind a TCP port');
  server = nextServer;
  baseUrl = `http://127.0.0.1:${address.port}`;
}

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
  const organizer = await pool.query<{ id: string }>(
    "SELECT id FROM users WHERE email = 'organizador-a@catraca.local' AND role = 'organizer'",
  );
  const event = await new EventsService(new EventsRepository(pool)).createDraft(
    { id: organizer.rows[0]!.id, role: 'organizer' },
    {
      name: eventName,
      startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      venue: 'Organizer Browser Hall',
      capacity: 3,
      priceCents: 10_000,
    },
  );
  eventId = event.id;
  eventIds.push(eventId);
  const organizerB = await pool.query<{ id: string }>(
    "SELECT id FROM users WHERE email = 'organizador-b@catraca.local' AND role = 'organizer'",
  );
  const eventB = await new EventsService(new EventsRepository(pool)).createDraft(
    { id: organizerB.rows[0]!.id, role: 'organizer' },
    {
      name: eventBName,
      startsAt: new Date(Date.now() + 4 * 86_400_000).toISOString(),
      venue: 'Organizer B Browser Hall',
      capacity: 4,
      priceCents: 2_500,
    },
  );
  await new EventsService(new EventsRepository(pool)).publish(
    { id: organizerB.rows[0]!.id, role: 'organizer' },
    eventB.id,
  );
  eventBId = eventB.id;
  eventIds.push(eventBId);
  const eventBDraft = await new EventsService(new EventsRepository(pool)).createDraft(
    { id: organizerB.rows[0]!.id, role: 'organizer' },
    {
      name: eventBDraftName,
      startsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      venue: 'Organizer B Private Draft Hall',
      capacity: 2,
      priceCents: 3_500,
    },
  );
  eventBDraftId = eventBDraft.id;
  eventIds.push(eventBDraftId);
  browser = await chromium.launch({ headless: true });
  await listen();
});

afterAll(async () => {
  await browser?.close();
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (eventIds.length > 0) {
    await pool.query('DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = ANY($1::uuid[]))', [eventIds]);
    await pool.query('DELETE FROM tickets WHERE event_id = ANY($1::uuid[])', [eventIds]);
    await pool.query('DELETE FROM events WHERE id = ANY($1::uuid[])', [eventIds]);
  }
  await closePool();
});

describe('F06 organizer browser operations', () => {
  // Full two-channel purchase coverage is blocked on the consumer composition:
  // createApp defaults partnerRouter to an empty router, and this branch has no
  // F04 storefront checkout route. Direct TicketingService fixtures below only
  // exercise F03 and must not be reported as route-level channel evidence.
  it('publishes, checks in a real ticket, and cancels through the production app routes', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${baseUrl}/login`);
    await page.getByLabel('Email').fill('organizador-a@catraca.local');
    await page.getByLabel('Password').fill('CatracaOrgA!2026');
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.waitForURL(`${baseUrl}/`);

    const managementUrl = `${baseUrl}/organizer/events/${eventId}`;
    await page.goto(`${baseUrl}/organizer/events`);
    expect(await page.getByText(eventName, { exact: true }).isVisible()).toBe(true);
    expect(await page.getByText(eventBName, { exact: true }).count()).toBe(0);

    await page.goto(managementUrl);
    expect(await page.getByText('Status: draft').isVisible()).toBe(true);
    await page.getByRole('button', { name: 'Publish event' }).click();
    await page.waitForURL(managementUrl);
    expect(await page.getByText('Status: published').isVisible()).toBe(true);
    expect(await page.getByText('Check in ticket').isVisible()).toBe(true);

    await page.goto(`${baseUrl}/events`);
    expect(await page.locator('body').innerText()).toContain(eventName);
    await page.goto(`${baseUrl}/events/${eventId}`);
    expect(await page.locator('body').innerText()).toContain(eventName);
    await page.goto(managementUrl);
    await page.getByLabel('Name').fill('F06-browser-operations-edited');
    await page.getByLabel('Start date and time (ISO-8601 with offset)').fill(new Date(Date.now() + 6 * 86_400_000).toISOString());
    await page.getByLabel('Venue').fill('Organizer Browser Hall Updated');
    await page.getByLabel('Capacity').fill('5');
    await page.getByLabel('Price in reais').fill('125.00');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.waitForURL(managementUrl);
    expect(await page.getByRole('heading', { name: 'F06-browser-operations-edited' }).isVisible()).toBe(true);

    const ownManagementToken = await page.locator('input[name="_csrf"]').first().inputValue();
    const eventBBefore = await pool.query(
      `SELECT name, starts_at::text AS starts_at, venue, capacity, price_cents, status
       FROM events WHERE id = $1`,
      [eventBId],
    );
    const foreignPage = await page.goto(`${baseUrl}/organizer/events/${eventBId}`);
    expect(foreignPage?.status()).toBe(404);
    expect(await page.locator('body').innerText()).not.toContain(eventBName);
    await page.goto(managementUrl);
    const foreignEdit = await page.context().request.post(`${baseUrl}/organizer/events/${eventBId}/edit`, {
      form: {
        _csrf: ownManagementToken,
        name: 'F06-forged-cross-owner-edit',
        startsAt: new Date(Date.now() + 8 * 86_400_000).toISOString(),
        venue: 'F06-forged-cross-owner-venue',
        capacity: '99',
        price: '999.00',
      },
    });
    expect(foreignEdit.status()).toBe(404);
    expect(await foreignEdit.text()).not.toContain(eventBName);
    const eventBDraftBefore = await pool.query<{ name: string; status: string }>(
      'SELECT name, status FROM events WHERE id = $1',
      [eventBDraftId],
    );
    const foreignPublish = await page.context().request.post(`${baseUrl}/organizer/events/${eventBDraftId}/publish`, {
      form: { _csrf: ownManagementToken },
    });
    expect(foreignPublish.status()).toBe(404);
    expect(await foreignPublish.text()).not.toContain(eventBDraftName);
    const eventBDraftAfter = await pool.query<{ name: string; status: string }>(
      'SELECT name, status FROM events WHERE id = $1',
      [eventBDraftId],
    );
    expect(eventBDraftAfter.rows).toEqual(eventBDraftBefore.rows);
    const eventBAfter = await pool.query(
      `SELECT name, starts_at::text AS starts_at, venue, capacity, price_cents, status
       FROM events WHERE id = $1`,
      [eventBId],
    );
    expect(eventBAfter.rows).toEqual(eventBBefore.rows);

    const ownerBContext = await browser.newContext();
    const ownerBPage = await ownerBContext.newPage();
    await ownerBPage.goto(`${baseUrl}/login`);
    await ownerBPage.getByLabel('Email').fill('organizador-b@catraca.local');
    await ownerBPage.getByLabel('Password').fill('CatracaOrgB!2026');
    await ownerBPage.getByRole('button', { name: 'Log in' }).click();
    await ownerBPage.waitForURL(`${baseUrl}/`);
    await ownerBPage.goto(`${baseUrl}/organizer/events`);
    expect(await ownerBPage.getByText(eventBName, { exact: true }).isVisible()).toBe(true);
    expect(await ownerBPage.getByText(eventBDraftName, { exact: true }).isVisible()).toBe(true);
    expect(await ownerBPage.getByText(eventName, { exact: true }).count()).toBe(0);
    expect(await ownerBPage.goto(`${baseUrl}/organizer/events/${eventBId}`).then((response) => response?.status())).toBe(200);
    await ownerBPage.goto(`${baseUrl}/organizer/events/${eventBDraftId}`);
    expect(await ownerBPage.getByText('Status: draft').isVisible()).toBe(true);
    await ownerBPage.getByRole('button', { name: 'Publish event' }).click();
    await ownerBPage.waitForURL(`${baseUrl}/organizer/events/${eventBDraftId}`);
    expect(await ownerBPage.getByText('Status: published').isVisible()).toBe(true);
    await ownerBContext.close();

    const visitorContext = await browser.newContext();
    const visitorPage = await visitorContext.newPage();
    await visitorPage.goto(managementUrl);
    await visitorPage.waitForURL(`${baseUrl}/login`);
    expect(await visitorPage.locator('body').innerText()).not.toContain('F06-browser-operations-edited');
    await visitorContext.close();

    const participantContext = await browser.newContext();
    const participantPage = await participantContext.newPage();
    await participantPage.goto(`${baseUrl}/login`);
    await participantPage.getByLabel('Email').fill('participante@catraca.local');
    await participantPage.getByLabel('Password').fill('CatracaParticipante!2026');
    await participantPage.getByRole('button', { name: 'Log in' }).click();
    await participantPage.waitForURL(`${baseUrl}/`);
    const participantDenied = await participantPage.goto(managementUrl);
    expect(participantDenied?.status()).toBe(403);
    expect(await participantPage.locator('body').innerText()).not.toContain('F06-browser-operations-edited');
    await participantContext.close();

    const ticketing = new TicketingService(new TicketingRepository(pool), {
      schedulePayment: () => ({ outcome: 'approved', delayMs: 0 }),
    });
    const ticket = await ticketing.purchaseTicket({
      eventId,
      channel: 'partner',
      buyerEmail: `f06-browser-ticket-${Date.now()}@example.test`,
      cardNumber: '4111111111110001',
    });
    await new PaymentWorker(new TicketingRepository(pool)).processDueJobs(eventId);

    await page.getByLabel('Ticket code').fill(ticket.code);
    await page.getByRole('button', { name: 'Check in' }).click();
    expect(await page.getByRole('status').textContent()).toBe('Entrada liberada');
    expect(await page.locator('dd').nth(0).textContent()).toBe('1');
    expect(await page.locator('dd').nth(2).textContent()).toBe('1');

    await page.getByRole('button', { name: 'Cancel event' }).click();
    await page.waitForURL(managementUrl);
    expect(await page.getByText('Status: cancelled').isVisible()).toBe(true);
    await page.goto(`${baseUrl}/events`);
    expect(await page.locator('body').innerText()).not.toContain('F06-browser-operations-edited');
    await page.goto(managementUrl);
    expect(await page.locator('dd').nth(0).textContent()).toBe('0');
    expect(await page.locator('dd').nth(2).textContent()).toBe('0');
    expect(await page.locator('dd').nth(5).textContent()).toBe('1');
    expect((await ticketing.getTicket(ticket.ticketId)).checkedIn).toBe(true);
    expect((await ticketing.getTicket(ticket.ticketId)).status).toBe('refunded');
    await context.close();
  }, 30_000);
});
