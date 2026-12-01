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
      name: `F06-browser-operations-${Date.now()}`,
      startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      venue: 'Organizer Browser Hall',
      capacity: 3,
      priceCents: 10_000,
    },
  );
  eventId = event.id;
  browser = await chromium.launch({ headless: true });
  await listen();
});

afterAll(async () => {
  await browser?.close();
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (eventId) {
    await pool.query('DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = $1)', [eventId]);
    await pool.query('DELETE FROM tickets WHERE event_id = $1', [eventId]);
    await pool.query('DELETE FROM events WHERE id = $1', [eventId]);
  }
  await closePool();
});

describe('F06 organizer browser operations', () => {
  it('publishes, checks in a real ticket, and cancels through the production app routes', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${baseUrl}/login`);
    await page.getByLabel('Email').fill('organizador-a@catraca.local');
    await page.getByLabel('Password').fill('CatracaOrgA!2026');
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.waitForURL(`${baseUrl}/`);

    const managementUrl = `${baseUrl}/organizer/events/${eventId}`;
    await page.goto(managementUrl);
    expect(await page.getByText('Status: draft').isVisible()).toBe(true);
    await page.getByRole('button', { name: 'Publish event' }).click();
    await page.waitForURL(managementUrl);
    expect(await page.getByText('Status: published').isVisible()).toBe(true);
    expect(await page.getByText('Check in ticket').isVisible()).toBe(true);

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
    expect(await page.locator('dd').nth(0).textContent()).toBe('0');
    expect(await page.locator('dd').nth(2).textContent()).toBe('0');
    expect(await page.locator('dd').nth(5).textContent()).toBe('1');
    expect((await ticketing.getTicket(ticket.ticketId)).checkedIn).toBe(true);
    expect((await ticketing.getTicket(ticket.ticketId)).status).toBe('refunded');
    await context.close();
  }, 30_000);
});
