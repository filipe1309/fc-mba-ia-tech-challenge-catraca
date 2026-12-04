import { randomUUID } from 'node:crypto';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { csrfProtection } from '../../../src/modules/identity/csrf.js';
import { createIdentityRouter } from '../../../src/modules/identity/routes.js';
import { createSessionMiddleware } from '../../../src/modules/identity/session-store.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';
import { createStorefrontRouter } from '../../../src/modules/storefront/routes.js';

let browser: Browser;
let server: Server;
let baseUrl: string;
let eventId: string;
let eventName: string;
let participantEmail: string;
const eventIds: string[] = [];

function createTestApp(): express.Express {
  const app = express();
  app.use(createSessionMiddleware(pool, 'f04-e2e-session-secret-is-long-enough-for-tests', false));
  app.use(express.urlencoded({ extended: false }));
  app.use(csrfProtection);
  app.use(createStorefrontRouter({ database: pool, ticketingService: new TicketingService(new TicketingRepository(pool)) }));
  app.use(createIdentityRouter(pool, false));
  return app;
}

async function listen(): Promise<void> {
  const nextServer = createServer(createTestApp());
  await new Promise<void>((resolve, reject) => {
    nextServer.once('error', reject);
    nextServer.listen(0, '127.0.0.1', resolve);
  });
  const address = nextServer.address();
  if (!address || typeof address === 'string') throw new Error('Storefront browser server did not bind a TCP port');
  server = nextServer;
  baseUrl = `http://127.0.0.1:${address.port}`;
}

async function closeServer(): Promise<void> {
  if (!server) return;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
  browser = await chromium.launch({ headless: true });
  const organizer = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1 AND role = \'organizer\'',
    ['organizador-a@catraca.local'],
  );
  const participant = await pool.query<{ email: string }>(
    'SELECT email FROM users WHERE email = $1 AND role = \'participant\'',
    ['participante@catraca.local'],
  );
  participantEmail = participant.rows[0]!.email;
  const events = new EventsService(new EventsRepository(pool));
  const actor = { id: organizer.rows[0]!.id, role: 'organizer' as const };
  eventName = `F04-browser-${randomUUID()}`;
  const event = await events.createDraft(actor, {
    name: eventName,
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    venue: 'Browser Storefront Hall',
    capacity: 3,
    priceCents: 2_599,
  });
  await events.publish(actor, event.id);
  eventId = event.id;
  eventIds.push(event.id);
  await listen();
});

afterAll(async () => {
  await browser?.close();
  await closeServer();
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

describe('participant storefront browser purchase', () => {
  it('creates a pending ticket, reloads the settled status, and hides a same-email partner sale', async () => {
    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    await ownerPage.goto(`${baseUrl}/login`);
    await ownerPage.getByLabel('Email').fill(participantEmail);
    await ownerPage.getByLabel('Password').fill('CatracaParticipante!2026');
    await ownerPage.getByRole('button', { name: 'Log in' }).click();
    await ownerPage.waitForURL(`${baseUrl}/`);
    expect(await ownerPage.getByRole('heading', { name: 'Eventos disponíveis' }).isVisible()).toBe(true);
    await ownerPage
      .locator('article')
      .filter({ hasText: eventName })
      .getByRole('link', { name: 'Comprar 1 ingresso' })
      .click();
    await ownerPage.getByLabel('Número do cartão').fill('1111111111110001');
    await ownerPage.getByRole('button', { name: 'Comprar 1 ingresso' }).click();
    await ownerPage.waitForURL(/\/purchases\/[0-9a-f-]+$/);
    expect(await ownerPage.getByText('Status: pendente').isVisible()).toBe(true);
    const resultUrl = ownerPage.url();

    const ownTicket = await pool.query<{ id: string; code: string }>(
      'SELECT id, code FROM tickets WHERE event_id = $1 AND participant_user_id = (SELECT id FROM users WHERE email = $2) AND channel = \'storefront\'',
      [eventId, participantEmail],
    );
    expect(ownTicket.rows).toHaveLength(1);
    const partner = await new TicketingService(new TicketingRepository(pool)).purchaseTicket({
      eventId,
      channel: 'partner',
      buyerEmail: participantEmail,
      cardNumber: '1111111111110001',
    });

    await new Promise((resolve) => setTimeout(resolve, 2_700));
    await new PaymentWorker(new TicketingRepository(pool)).processDueJobs(eventId);
    await ownerPage.reload();
    expect(await ownerPage.getByText('Status: confirmado').isVisible()).toBe(true);
    await ownerPage.goto(`${baseUrl}/my/tickets`);
    expect(await ownerPage.getByText(ownTicket.rows[0]!.code).isVisible()).toBe(true);
    const partnerTicket = await pool.query<{ code: string }>('SELECT code FROM tickets WHERE id = $1', [partner.ticketId]);
    expect(await ownerPage.getByText(partnerTicket.rows[0]!.code).count()).toBe(0);

    const otherContext = await browser.newContext();
    const otherPage = await otherContext.newPage();
    await otherPage.goto(`${baseUrl}/participants/new`);
    await otherPage.getByLabel('Nome').fill('Another participant');
    await otherPage.getByLabel('E-mail').fill(`f04-${randomUUID()}@example.test`);
    await otherPage.getByLabel('Senha').fill('CatracaNewParticipant!2026');
    await otherPage.getByRole('button', { name: 'Criar conta' }).click();
    await otherPage.waitForURL(`${baseUrl}/`);
    await otherPage.goto(`${baseUrl}/my/tickets`);
    expect(await otherPage.getByText('Você ainda não possui ingressos.').isVisible()).toBe(true);

    expect(resultUrl).toContain('/purchases/');
    await otherContext.close();
    await ownerContext.close();
  }, 15_000);
});