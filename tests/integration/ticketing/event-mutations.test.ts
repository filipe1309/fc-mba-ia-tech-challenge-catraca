import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';
import type { PaymentOutcome } from '../../../src/modules/ticketing/domain/payment-schedule.js';
import { TicketingMetrics } from '../../../src/modules/ticketing/infrastructure/ticketing-metrics.js';
import type { TicketingRepositoryPort } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';

let organizerId: string;
let participantId: string;
const eventIds: string[] = [];

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
  const organizers = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1',
    ['organizador-a@catraca.local'],
  );
  const participants = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1',
    ['participante@catraca.local'],
  );
  organizerId = organizers.rows[0]!.id;
  participantId = participants.rows[0]!.id;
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

async function createPublishedEvent(capacity: number, priceCents: number): Promise<string> {
  const events = new EventsService(new EventsRepository(pool));
  const actor = { id: organizerId, role: 'organizer' as const };
  const created = await events.createDraft(actor, {
    name: `F03-mutation-${randomUUID()}`,
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    venue: 'Mutation Hall',
    capacity,
    priceCents,
  });
  await events.publish(actor, created.id);
  eventIds.push(created.id);
  return created.id;
}

function serviceWithOutcome(repository: TicketingRepository, outcome: PaymentOutcome): TicketingService {
  return new TicketingService(repository, { schedulePayment: () => ({ outcome, delayMs: 0 }) });
}

describe('F03 event mutations', () => {
  it('freezes historical ticket prices while later purchases use the updated event price', async () => {
    const eventId = await createPublishedEvent(4, 10_000);
    const service = new TicketingService(new TicketingRepository(pool));
    const purchase = (cardNumber: string) => service.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'participant@example.test',
      cardNumber,
    });

    const first = await purchase('1111111111110001');
    await service.editEvent({
      eventId,
      organizerId,
      startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      capacity: 4,
      priceCents: 15_000,
    });
    const second = await purchase('1111111111110002');
    const prices = await pool.query<{ id: string; price_paid_cents: number }>(
      'SELECT id, price_paid_cents FROM tickets WHERE id = ANY($1::uuid[]) ORDER BY id',
      [[first.ticketId, second.ticketId]],
    );
    expect(new Map(prices.rows.map((row) => [row.id, row.price_paid_cents]))).toEqual(
      new Map([[first.ticketId, 10_000], [second.ticketId, 15_000]]),
    );
  });

  it('counts pending and confirmed occupancy when rejecting a capacity reduction', async () => {
    const eventId = await createPublishedEvent(3, 10_000);
    const repository = new TicketingRepository(pool);
    const service = serviceWithOutcome(repository, 'approved');
    const confirmed = await service.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'confirmed@example.test',
      cardNumber: '1111111111110001',
    });
    expect(await new PaymentWorker(repository).processDueJobs(eventId)).toBe(1);
    const pending = await new TicketingService(repository).purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'pending@example.test',
      cardNumber: '1111111111110001',
    });
    const occupancy = await pool.query<{ status: string }>(
      'SELECT status FROM tickets WHERE id = ANY($1::uuid[]) ORDER BY status',
      [[confirmed.ticketId, pending.ticketId]],
    );
    expect(occupancy.rows.map(({ status }) => status)).toEqual(['confirmed', 'pending']);

    await expect(service.editEvent({
      eventId,
      organizerId,
      startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      capacity: 1,
      priceCents: 20_000,
    })).rejects.toMatchObject({ code: 'capacity_below_occupancy' });

    const event = await pool.query(
      'SELECT capacity, price_cents FROM events WHERE id = $1',
      [eventId],
    );
    expect(event.rows).toEqual([{ capacity: 3, price_cents: 10_000 }]);
  });

  it('accepts capacity equal to or above occupancy and rejects invalid date or price without partial updates', async () => {
    const eventId = await createPublishedEvent(3, 10_000);
    const service = new TicketingService(new TicketingRepository(pool));
    await service.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'capacity-boundary@example.test',
      cardNumber: '1111111111110001',
    });
    const validBase = {
      eventId,
      organizerId,
      startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      priceCents: 15_000,
    };

    await expect(service.editEvent({ ...validBase, capacity: 1 })).resolves.toMatchObject({ capacity: 1 });
    await expect(service.editEvent({ ...validBase, capacity: 2 })).resolves.toMatchObject({ capacity: 2 });
    await expect(service.editEvent({ ...validBase, capacity: 2, startsAt: new Date(Date.now() - 1_000).toISOString() }))
      .rejects.toMatchObject({ code: 'event_not_editable' });
    await expect(service.editEvent({ ...validBase, capacity: 2, priceCents: 0 }))
      .rejects.toMatchObject({ code: 'event_not_editable' });

    const event = await pool.query<{ capacity: number; price_cents: number }>(
      'SELECT capacity, price_cents FROM events WHERE id = $1',
      [eventId],
    );
    expect(event.rows).toEqual([{ capacity: 2, price_cents: 15_000 }]);
  });

  it('cancels pending tickets and jobs atomically, refunds confirmed tickets, and preserves declined tickets', async () => {
    const eventId = await createPublishedEvent(5, 10_000);
    const repository = new TicketingRepository(pool);
    const approvedService = serviceWithOutcome(repository, 'approved');
    const declinedService = serviceWithOutcome(repository, 'declined');
    const pendingService = new TicketingService(repository);
    const purchase = (service: TicketingService, cardNumber: string) => service.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'participant@example.test',
      cardNumber,
    });

    const approved = await purchase(approvedService, '1111111111110001');
    await new PaymentWorker(repository).processDueJobs(eventId);
    const declined = await purchase(declinedService, '1111111111110002');
    await new PaymentWorker(repository).processDueJobs(eventId);
    const pending = await purchase(pendingService, '1111111111110004');

    const cancellationStartedAt = performance.now();
    const cancelled = await pendingService.cancelEvent({ eventId, organizerId });
    expect(performance.now() - cancellationStartedAt).toBeLessThan(10_000);
    expect(cancelled).toEqual({ eventId, status: 'cancelled', ticketsCancelled: 1, ticketsRefunded: 1, jobsCancelled: 1 });

    const states = await pool.query(
      `SELECT t.id, t.status AS ticket_status, j.state AS job_state, j.terminal_reason
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.id = ANY($1::uuid[]) ORDER BY t.id`,
      [[approved.ticketId, declined.ticketId, pending.ticketId]],
    );
    const byId = new Map(states.rows.map((row) => [row.id as string, row]));
    expect(byId.get(approved.ticketId)).toMatchObject({ ticket_status: 'refunded', job_state: 'completed', terminal_reason: null });
    expect(byId.get(declined.ticketId)).toMatchObject({ ticket_status: 'declined', job_state: 'completed', terminal_reason: null });
    expect(byId.get(pending.ticketId)).toMatchObject({ ticket_status: 'cancelled', job_state: 'cancelled', terminal_reason: 'event_cancelled' });
    expect(await new PaymentWorker(repository).processDueJobs(eventId)).toBe(0);
    expect(await pendingService.getEventSalesSummary(eventId)).toMatchObject({
      confirmed: 0,
      pending: 0,
      checkIns: 0,
      availableSeats: 0,
      revenueCents: 0,
      refunded: 1,
    });
    expect(await pendingService.cancelEvent({ eventId, organizerId })).toEqual({
      eventId,
      status: 'cancelled',
      ticketsCancelled: 0,
      ticketsRefunded: 0,
      jobsCancelled: 0,
    });
  });

  it('matches the sales summary to an independent PostgreSQL aggregation across both sales channels', async () => {
    const eventId = await createPublishedEvent(8, 10_000);
    const repository = new TicketingRepository(pool);
    const service = new TicketingService(repository, {
      schedulePayment: (cardNumber) => ({
        outcome: cardNumber.endsWith('0002') ? 'declined' : 'approved',
        delayMs: cardNumber.endsWith('0004') ? 35_000 : 0,
      }),
    });
    const purchases = await Promise.all([
      service.purchaseTicket({
        eventId,
        channel: 'storefront',
        participantUserId: participantId,
        buyerEmail: 'summary-storefront-confirmed@example.test',
        cardNumber: '1111111111110001',
      }),
      service.purchaseTicket({
        eventId,
        channel: 'partner',
        buyerEmail: 'summary-partner-confirmed@example.test',
        cardNumber: '1111111111110001',
      }),
      service.purchaseTicket({
        eventId,
        channel: 'storefront',
        participantUserId: participantId,
        buyerEmail: 'summary-declined@example.test',
        cardNumber: '1111111111110002',
      }),
      service.purchaseTicket({
        eventId,
        channel: 'partner',
        buyerEmail: 'summary-pending@example.test',
        cardNumber: '1111111111110004',
      }),
    ]);
    expect(await new PaymentWorker(repository).processDueJobs(eventId)).toBe(3);
    await service.checkInTicket({ eventId, code: purchases[0]!.code });

    const independent = await pool.query<{
      confirmed: number;
      pending: number;
      check_ins: number;
      available_seats: number;
      revenue_cents: number;
      refunded: number;
    }>(
            `SELECT count(*) FILTER (WHERE t.status = 'confirmed')::int AS confirmed,
              count(*) FILTER (WHERE t.status = 'pending')::int AS pending,
              count(*) FILTER (WHERE t.status = 'confirmed' AND t.checked_in)::int AS check_ins,
              (e.capacity - count(*) FILTER (WHERE t.status IN ('pending', 'confirmed')))::int AS available_seats,
              coalesce(sum(t.price_paid_cents) FILTER (WHERE t.status = 'confirmed'), 0)::bigint::text::int AS revenue_cents,
              count(*) FILTER (WHERE t.status = 'refunded')::int AS refunded
       FROM events e LEFT JOIN tickets t ON t.event_id = e.id
       WHERE e.id = $1
       GROUP BY e.id, e.capacity`,
      [eventId],
    );
    expect(await service.getEventSalesSummary(eventId)).toEqual({
      confirmed: independent.rows[0]!.confirmed,
      pending: independent.rows[0]!.pending,
      checkIns: independent.rows[0]!.check_ins,
      availableSeats: independent.rows[0]!.available_seats,
      revenueCents: independent.rows[0]!.revenue_cents,
      refunded: independent.rows[0]!.refunded,
    });
    expect(independent.rows[0]).toEqual({
      confirmed: 2,
      pending: 1,
      check_ins: 1,
      available_seats: 5,
      revenue_cents: 20_000,
      refunded: 0,
    });
  });

  it('returns an owner-filtered event and its metrics as one dashboard snapshot', async () => {
    const eventId = await createPublishedEvent(4, 12_500);
    const repository = new TicketingRepository(pool);
    const service = new TicketingService(repository, {
      schedulePayment: () => ({ outcome: 'approved', delayMs: 35_000 }),
    });
    const eventBeforePurchase = await new EventsRepository(pool).findOwnedBy(organizerId, eventId);
    expect(eventBeforePurchase).not.toBeNull();

    await service.purchaseTicket({
      eventId,
      channel: 'partner',
      buyerEmail: 'dashboard-snapshot@example.test',
      cardNumber: '1111111111110001',
    });

    const snapshotQuery = vi.spyOn(pool, 'query');
    const snapshot = await service.getOwnedEventSalesSnapshot(organizerId, eventId);
    const aggregateSql = snapshotQuery.mock.calls.find(([query]) =>
      typeof query === 'string' && query.includes('WHERE e.organizer_id = $1 AND e.id = $2'))?.[0];
    snapshotQuery.mockRestore();
    expect(aggregateSql).toContain('AS available_seats');
    expect(snapshot).toMatchObject({
      event: {
        id: eventId,
        organizerId,
        name: eventBeforePurchase!.name,
        startsAt: eventBeforePurchase!.startsAt,
        venue: eventBeforePurchase!.venue,
        capacity: 4,
        priceCents: 12_500,
        status: 'published',
        createdAt: eventBeforePurchase!.createdAt,
        updatedAt: eventBeforePurchase!.updatedAt,
      },
      summary: {
        confirmed: 0,
        pending: 1,
        checkIns: 0,
        availableSeats: 3,
        revenueCents: 0,
        refunded: 0,
      },
    });
    await expect(service.getOwnedEventSalesSnapshot(randomUUID(), eventId)).resolves.toBeNull();
    await expect(service.getOwnedEventSalesSnapshot(organizerId, randomUUID())).resolves.toBeNull();
  });

  it('rolls back all cancellation writes and emits no transition metrics when job terminalization fails', async () => {
    const eventId = await createPublishedEvent(5, 10_000);
    const repository = new TicketingRepository(pool);
    const approvedService = serviceWithOutcome(repository, 'approved');
    const declinedService = serviceWithOutcome(repository, 'declined');
    const pendingService = new TicketingService(repository, {
      schedulePayment: () => ({ outcome: 'approved', delayMs: 35_000 }),
    });
    const purchase = (service: TicketingService) => service.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: `rollback-${randomUUID()}@example.test`,
      cardNumber: '1111111111110001',
    });
    const confirmed = await purchase(approvedService);
    await new PaymentWorker(repository).processDueJobs(eventId);
    const declined = await purchase(declinedService);
    await new PaymentWorker(repository).processDueJobs(eventId);
    const pending = await purchase(pendingService);
    const metrics = new TicketingMetrics();
    const failingRepository = new Proxy(repository, {
      get(target, property) {
        if (property === 'cancelPaymentJob') {
          return async () => { throw new Error('injected_job_terminalization_failure'); };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }) as TicketingRepositoryPort;
    const failingService = new TicketingService(failingRepository, { metrics });
    const tickets = [confirmed.ticketId, declined.ticketId, pending.ticketId].sort();
    const before = await pool.query(
      `SELECT t.id, t.status AS ticket_status, j.state AS job_state
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.id = ANY($1::uuid[]) ORDER BY t.id`,
      [tickets],
    );

    await expect(failingService.cancelEvent({ eventId, organizerId }))
      .rejects.toThrow('injected_job_terminalization_failure');

    const after = await pool.query(
      `SELECT t.id, t.status AS ticket_status, j.state AS job_state
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.id = ANY($1::uuid[]) ORDER BY t.id`,
      [tickets],
    );
    const event = await pool.query<{ status: string }>('SELECT status FROM events WHERE id = $1', [eventId]);
    expect(after.rows).toEqual(before.rows);
    expect(event.rows).toEqual([{ status: 'published' }]);
    expect(metrics.snapshot().filter((metric) => metric.name === 'ticket_state_transition_total')).toEqual([]);
  });

  it('covers every check-in state and preserves the normative message precedence', async () => {
    const eventId = await createPublishedEvent(5, 10_000);
    const otherEventId = await createPublishedEvent(1, 10_000);
    const repository = new TicketingRepository(pool);
    const pendingService = new TicketingService(repository);
    const pending = await pendingService.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'checkin-pending@example.test',
      cardNumber: '1111111111110004',
    });
    const declined = await serviceWithOutcome(repository, 'declined').purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'checkin-declined@example.test',
      cardNumber: '1111111111110002',
    });
    const confirmed = await serviceWithOutcome(repository, 'approved').purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'checkin-confirmed@example.test',
      cardNumber: '1111111111110001',
    });
    const otherEventTicket = await pendingService.purchaseTicket({
      eventId: otherEventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'checkin-other-event@example.test',
      cardNumber: '1111111111110004',
    });

    expect(await new PaymentWorker(repository).processDueJobs(eventId)).toBe(2);
    const statuses = await pool.query<{ id: string; status: string }>(
      'SELECT id, status FROM tickets WHERE id = ANY($1::uuid[]) ORDER BY id',
      [[pending.ticketId, declined.ticketId, confirmed.ticketId]],
    );
    expect(new Map(statuses.rows.map(({ id, status }) => [id, status]))).toEqual(new Map([
      [pending.ticketId, 'pending'],
      [declined.ticketId, 'declined'],
      [confirmed.ticketId, 'confirmed'],
    ]));

    const service = serviceWithOutcome(repository, 'approved');
    expect(await service.checkInTicket({ eventId, code: pending.code })).toEqual({ result: 'Ingresso não confirmado' });
    expect(await service.checkInTicket({ eventId, code: declined.code })).toEqual({ result: 'Ingresso não confirmado' });
    expect(await service.checkInTicket({ eventId, code: otherEventTicket.code })).toEqual({
      result: 'Ingresso inválido para este evento',
    });
    expect(await service.checkInTicket({ eventId, code: 'not-a-real-code' })).toEqual({
      result: 'Ingresso inválido para este evento',
    });
    expect((await service.checkInTicket({ eventId, code: confirmed.code })).result).toBe('Entrada liberada');
    expect(await service.checkInTicket({ eventId, code: confirmed.code })).toEqual({ result: 'Ingresso já utilizado' });

    await service.cancelEvent({ eventId, organizerId });
    const refunded = await pool.query<{ status: string }>(
      'SELECT status FROM tickets WHERE id = $1',
      [confirmed.ticketId],
    );
    expect(refunded.rows).toEqual([{ status: 'refunded' }]);
    expect(await service.checkInTicket({ eventId, code: confirmed.code })).toEqual({ result: 'Evento cancelado' });
    expect(await service.checkInTicket({ eventId, code: pending.code })).toEqual({ result: 'Evento cancelado' });
    expect(await service.checkInTicket({ eventId, code: declined.code })).toEqual({ result: 'Evento cancelado' });
    expect(await service.checkInTicket({ eventId, code: 'not-a-real-code' })).toEqual({
      result: 'Ingresso inválido para este evento',
    });
    expect(await service.getEventSalesSummary(eventId)).toMatchObject({
      checkIns: 0,
      availableSeats: 0,
      pending: 0,
      confirmed: 0,
      refunded: 1,
    });
  });
});
