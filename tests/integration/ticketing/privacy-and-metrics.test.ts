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

describe('F03 privacy and metrics', () => {
  it('records bounded operational metrics without exposing card, identity, code, or event identifiers', async () => {
    const eventId = await createPublishedEvent();
    const metrics = new TicketingMetrics();
    const repository = new TicketingRepository(pool, metrics);
    const service = new TicketingService(repository, {
      metrics,
      schedulePayment: () => ({ outcome: 'approved', delayMs: 0 }),
    });
    const cardNumber = '1111111111110001';
    const buyerEmail = 'private-buyer@example.test';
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

    const worker = new PaymentWorker(repository, { metrics, eventIdFilter: eventId });
    expect(await worker.processDueJobs(eventId)).toBe(1);
    const snapshot = JSON.stringify(metrics.snapshot());
    expect(snapshot).not.toContain(cardNumber);
    expect(snapshot).not.toContain(buyerEmail);
    expect(snapshot).not.toContain(purchase.code);
    expect(snapshot).not.toContain(purchase.ticketId);
    expect(snapshot).not.toContain(eventId);
    expect(metrics.snapshot()).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'ticket_purchase_total', type: 'counter', value: 1 }),
      expect.objectContaining({ name: 'ticket_purchase_duration_seconds', type: 'histogram', count: 1 }),
      expect.objectContaining({ name: 'event_lock_wait_seconds', type: 'histogram', count: 1 }),
      expect.objectContaining({ name: 'ticket_state_transition_total', type: 'counter', value: 1 }),
      expect.objectContaining({ name: 'payment_job_lateness_seconds', type: 'histogram', count: 1 }),
      expect.objectContaining({ name: 'payment_job_pending', type: 'gauge', value: expect.any(Number) }),
    ]));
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
