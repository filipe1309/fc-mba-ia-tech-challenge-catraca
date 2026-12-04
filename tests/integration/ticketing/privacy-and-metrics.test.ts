import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingMetrics } from '../../../src/modules/ticketing/infrastructure/ticketing-metrics.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';

let organizerId: string;
let participantId: string;
const eventIds: string[] = [];

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
  const organizer = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1',
    ['organizador-a@catraca.local'],
  );
  const participant = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1',
    ['participante@catraca.local'],
  );
  organizerId = organizer.rows[0]!.id;
  participantId = participant.rows[0]!.id;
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
  await closePool();
});

async function createPublishedEvent(): Promise<string> {
  const events = new EventsService(new EventsRepository(pool));
  const actor = { id: organizerId, role: 'organizer' as const };
  const event = await events.createDraft(actor, {
    name: `F03-metrics-${randomUUID()}`,
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    venue: 'Metrics Hall',
    capacity: 4,
    priceCents: 7_500,
  });
  await events.publish(actor, event.id);
  eventIds.push(event.id);
  return event.id;
}

function containsPanFragment(serialized: string, pan: string, minimumFragmentLength: number): boolean {
  if (serialized.includes(pan)) return true;
  // Generated UUIDs are independent of card input, not evidence of storing its digits.
  const withoutIds = serialized.replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, '<uuid>');
  for (let start = 0; start < pan.length; start += 1) {
    for (let end = start + minimumFragmentLength; end <= pan.length; end += 1) {
      const fragment = pan.slice(start, end);
      if (new RegExp(`(^|\\D)${fragment}(?=\\D|$)`).test(withoutIds)) return true;
    }
  }
  return false;
}

function containsText(serialized: string, value: string): boolean {
  return serialized.includes(value);
}

describe('F03 privacy and metrics', () => {
  it('distinguishes independent UUIDs from persisted PAN fragments', () => {
    const pan = '4761736382740001';
    const payload = JSON.stringify({ id: 'a0001bcd-1234-4567-89ab-123456789abc' });
    expect(containsPanFragment(payload, pan, 4)).toBe(false);
    expect(containsPanFragment(JSON.stringify({ last4: '0001' }), pan, 4)).toBe(true);
    expect(containsPanFragment(JSON.stringify({ card: pan }), pan, 4)).toBe(true);
  });

  it('records bounded operational metrics without exposing card, identity, code, or event identifiers', async () => {
    const eventId = await createPublishedEvent();
    const metrics = new TicketingMetrics();
    const repository = new TicketingRepository(pool, metrics);
    const service = new TicketingService(repository, {
      metrics,
      schedulePayment: () => ({ outcome: 'approved', delayMs: 0 }),
    });
    const cardNumber = '4761736382740001';
    const buyerEmail = 'private-buyer@example.test';
    const capturedLogs: unknown[][] = [];
    const logSpies = [
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { capturedLogs.push(args); }),
      vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => { capturedLogs.push(args); }),
      vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { capturedLogs.push(args); }),
      vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { capturedLogs.push(args); }),
    ];

    try {
      const purchase = await service.purchaseTicket({
        eventId,
        channel: 'partner',
        buyerEmail,
        cardNumber,
      });

      await vi.waitFor(() => {
        expect(metrics.snapshot()).toEqual(expect.arrayContaining([
          expect.objectContaining({ name: 'payment_job_pending', type: 'gauge', value: expect.any(Number) }),
        ]));
      }, { interval: 10, timeout: 1_000 });

      const readTicket = await service.getTicket(purchase.ticketId);
      const worker = new PaymentWorker(repository, { metrics, eventIdFilter: eventId });
      expect(await worker.processDueJobs(eventId)).toBe(1);
      const confirmedCheckIn = await service.checkInTicket({ eventId, code: purchase.code });
      expect(confirmedCheckIn.result).toBe('Entrada liberada');
      const confirmedDto = confirmedCheckIn.result === 'Entrada liberada' ? confirmedCheckIn.ticket : null;
      expect(confirmedDto).not.toBeNull();
      const schemaColumns = await pool.query<{ table_name: string; column_name: string }>(
        `SELECT table_name, column_name FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name IN ('tickets', 'payment_jobs')`,
      );
      const invalidCardService = new TicketingService(new TicketingRepository(pool));
      let validationError = '';
      try {
        await invalidCardService.purchaseTicket({
          eventId,
          channel: 'partner',
          buyerEmail: 'invalid-card@example.test',
          cardNumber: `${cardNumber}9`,
        });
      } catch (error) {
        validationError = error instanceof Error ? error.message : String(error);
      }
      expect(validationError === 'invalid_purchase').toBe(true);
      const persisted = await pool.query<{ ticket: object; job: object }>(
        `SELECT to_jsonb(t) AS ticket, to_jsonb(j) AS job
         FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id WHERE t.id = $1`,
        [purchase.ticketId],
      );
      const eventCounts = await pool.query<{ tickets: number; jobs: number }>(
        `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = $1) AS tickets,
                (SELECT count(*)::int FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id
                 WHERE t.event_id = $1) AS jobs`,
        [eventId],
      );
      expect(eventCounts.rows).toEqual([{ tickets: 1, jobs: 1 }]);

      const metricsSnapshot = JSON.stringify(metrics.snapshot());
      const persistedJson = JSON.stringify(persisted.rows);
      const dtoAndErrorOutput = JSON.stringify({ purchase, readTicket, confirmedCheckIn, confirmedDto, validationError });
      const logOutput = JSON.stringify(capturedLogs);
      expect(containsPanFragment(metricsSnapshot, cardNumber, 4)).toBe(false);
      expect(containsPanFragment(persistedJson, cardNumber, 4)).toBe(false);
      expect(containsPanFragment(dtoAndErrorOutput, cardNumber, 4)).toBe(false);
      expect(containsPanFragment(logOutput, cardNumber, 4)).toBe(false);
      expect(schemaColumns.rows.some(({ column_name }) =>
        /(^|_)(card_number|card_last_?4|pan|cvv|last_?4)($|_)/i.test(column_name))).toBe(false);
      expect(containsText(metricsSnapshot, buyerEmail)).toBe(false);
      expect(containsText(logOutput, buyerEmail)).toBe(false);
      expect(containsText(metricsSnapshot, purchase.code)).toBe(false);
      expect(containsText(metricsSnapshot, purchase.ticketId)).toBe(false);
      expect(containsText(metricsSnapshot, eventId)).toBe(false);
      expect(persisted.rows).toHaveLength(1);
      expect(metrics.snapshot()).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'ticket_purchase_total', type: 'counter', value: 1 }),
        expect.objectContaining({ name: 'ticket_purchase_duration_seconds', type: 'histogram', count: 1 }),
        expect.objectContaining({ name: 'event_lock_wait_seconds', type: 'histogram', count: 1 }),
        expect.objectContaining({ name: 'ticket_state_transition_total', type: 'counter', value: 1 }),
        expect.objectContaining({ name: 'payment_job_lateness_seconds', type: 'histogram', count: 1 }),
        expect.objectContaining({ name: 'payment_job_pending', type: 'gauge', value: expect.any(Number) }),
      ]));
    } finally {
      for (const spy of logSpies) spy.mockRestore();
    }
  });

  it('measures cancellation duration and zeroes the terminal dashboard', async () => {
    const eventId = await createPublishedEvent();
    const metrics = new TicketingMetrics();
    const repository = new TicketingRepository(pool, metrics);
    const service = new TicketingService(repository, {
      metrics,
      schedulePayment: () => ({ outcome: 'approved', delayMs: 35_000 }),
    });
    await service.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'participant@example.test',
      cardNumber: '1111111111110003',
    });

    await service.cancelEvent({ eventId, organizerId });
    expect(await service.getEventSalesSummary(eventId)).toEqual({
      confirmed: 0,
      pending: 0,
      checkIns: 0,
      availableSeats: 0,
      revenueCents: 0,
      refunded: 0,
    });
    expect(metrics.snapshot()).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'event_cancel_duration_seconds', type: 'histogram', count: 1 }),
      expect.objectContaining({ name: 'ticket_state_transition_total', type: 'counter', value: 1 }),
    ]));
  });
});
