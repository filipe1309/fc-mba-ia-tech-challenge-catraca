import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import type { PaymentOutcome } from '../../../src/modules/ticketing/domain/payment-schedule.js';
import { TicketingRepository, type TicketingRepositoryPort } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL must be configured for PostgreSQL race tests.');

let organizerId: string;
let participantId: string;
const eventIds: string[] = [];

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

interface LockPause {
  readonly method: string;
  matches(args: readonly unknown[]): boolean;
}

interface RaceActor {
  readonly pool: Pool;
  readonly repository: TicketingRepositoryPort;
  readonly lockAcquired: Promise<number>;
  readonly backendPids: number[];
  release(): void;
}

function createActor(pause?: LockPause, shouldPause = true): RaceActor {
  const database = new Pool({ connectionString: databaseUrl, max: 2 });
  const base = new TicketingRepository(database);
  const lockAcquired = deferred<number>();
  const allowTransaction = deferred<void>();
  const backendPids: number[] = [];

  const repository = new Proxy(base, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== 'function') return value;
      if (pause && property === pause.method) {
        return async (...args: unknown[]) => {
          const client = args[0] as PoolClient;
          const pidResult = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          const matchesPause = pause.matches(args);
          const pid = pidResult.rows[0]!.pid;
          backendPids.push(pid);
          const result = await (value as (...methodArgs: unknown[]) => Promise<unknown>).apply(target, args);
          if (matchesPause && shouldPause) {
            lockAcquired.resolve(pid);
            await allowTransaction.promise;
          }
          return result;
        };
      }
      return (value as (...methodArgs: unknown[]) => unknown).bind(target);
    },
  }) as TicketingRepositoryPort;

  return {
    pool: database,
    repository,
    lockAcquired: lockAcquired.promise,
    backendPids,
    release: () => allowTransaction.resolve(),
  };
}

function createPausedActor(pause: LockPause): RaceActor {
  return createActor(pause);
}

function createObservedActor(pause: LockPause): RaceActor {
  return createActor(pause, false);
}

async function waitUntilBlocked(waiter: RaceActor, blockerPid: number): Promise<void> {
  await vi.waitFor(async () => {
    const waiterPid = waiter.backendPids.at(-1);
    expect(waiterPid).toBeDefined();
    expect(waiterPid).not.toBe(blockerPid);
    const result = await pool.query<{ blocked_by_winner: boolean }>(
      'SELECT $2::int = ANY(pg_blocking_pids($1::int)) AS blocked_by_winner',
      [waiterPid, blockerPid],
    );
    expect(result.rows[0]?.blocked_by_winner).toBe(true);
  }, { interval: 10, timeout: 2_000 });
}

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
  const users = await pool.query<{ id: string; role: string }>(
    "SELECT id, role FROM users WHERE email = ANY($1::text[])",
    [['organizador-a@catraca.local', 'participante@catraca.local']],
  );
  organizerId = users.rows.find((user) => user.role === 'organizer')!.id;
  participantId = users.rows.find((user) => user.role === 'participant')!.id;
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

async function createPublishedEvent(capacity = 5, priceCents = 10_000): Promise<string> {
  const events = new EventsService(new EventsRepository(pool));
  const actor = { id: organizerId, role: 'organizer' as const };
  const created = await events.createDraft(actor, {
    name: `F03-race-${randomUUID()}`,
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    venue: 'Race Hall',
    capacity,
    priceCents,
  });
  await events.publish(actor, created.id);
  eventIds.push(created.id);
  return created.id;
}

function service(repository: TicketingRepositoryPort, outcome: PaymentOutcome = 'approved'): TicketingService {
  return new TicketingService(repository, { schedulePayment: () => ({ outcome, delayMs: 0 }) });
}

function purchaseInput(eventId: string) {
  return {
    eventId,
    channel: 'storefront' as const,
    participantUserId: participantId,
    buyerEmail: `race-${randomUUID()}@example.test`,
    cardNumber: '1111111111110001',
  };
}

function editInput(eventId: string, capacity: number, priceCents: number) {
  return {
    eventId,
    organizerId,
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    capacity,
    priceCents,
  };
}

function eventPause(eventId: string, operation: string): LockPause {
  return {
    method: 'findEventForUpdate',
    matches: (args) => args[1] === eventId && args[2] === operation,
  };
}

function ticketPause(ticketId: string): LockPause {
  return { method: 'findTicketForUpdate', matches: (args) => args[1] === ticketId };
}

function eventTicketsPause(eventId: string): LockPause {
  return { method: 'findTicketsForUpdate', matches: (args) => args[1] === eventId };
}

function checkInPause(eventId: string, code: string): LockPause {
  return {
    method: 'findTicketByCodeForUpdate',
    matches: (args) => args[1] === eventId && args[2] === code,
  };
}

describe('F03 deterministic PostgreSQL lock races', () => {
  it('purchase-first serializes against an edit and rejects capacity below the new occupancy', async () => {
    const eventId = await createPublishedEvent();
    await service(new TicketingRepository(pool)).purchaseTicket(purchaseInput(eventId));
    const purchaseActor = createPausedActor(eventPause(eventId, 'purchase'));
    const editActor = createObservedActor(eventPause(eventId, 'edit'));
    try {
      const purchasePromise = service(purchaseActor.repository).purchaseTicket(purchaseInput(eventId));
      const purchasePid = await purchaseActor.lockAcquired;
      const editPromise = service(editActor.repository).editEvent(editInput(eventId, 1, 15_000));
      await waitUntilBlocked(editActor, purchasePid);
      purchaseActor.release();

      const purchase = await purchasePromise;
      await expect(editPromise).rejects.toMatchObject({ code: 'capacity_below_occupancy' });
      expect(purchase.pricePaidCents).toBe(10_000);
      const event = await pool.query('SELECT capacity, price_cents FROM events WHERE id = $1', [eventId]);
      expect(event.rows).toEqual([{ capacity: 5, price_cents: 10_000 }]);
    } finally {
      purchaseActor.release();
      editActor.release();
      await Promise.all([purchaseActor.pool.end(), editActor.pool.end()]);
    }
  });

  it('edit-first serializes against purchase and the purchase freezes the new terms', async () => {
    const eventId = await createPublishedEvent();
    const editActor = createPausedActor(eventPause(eventId, 'edit'));
    const purchaseActor = createObservedActor(eventPause(eventId, 'purchase'));
    try {
      const editPromise = service(editActor.repository).editEvent(editInput(eventId, 4, 15_000));
      const editPid = await editActor.lockAcquired;
      const purchasePromise = service(purchaseActor.repository).purchaseTicket(purchaseInput(eventId));
      await waitUntilBlocked(purchaseActor, editPid);
      editActor.release();

      await editPromise;
      const purchase = await purchasePromise;
      expect(purchase.pricePaidCents).toBe(15_000);
      const occupancy = await pool.query(
        'SELECT count(*)::int AS count FROM tickets WHERE event_id = $1 AND status IN (\'pending\', \'confirmed\')',
        [eventId],
      );
      expect(occupancy.rows[0]?.count).toBe(1);
    } finally {
      editActor.release();
      purchaseActor.release();
      await Promise.all([editActor.pool.end(), purchaseActor.pool.end()]);
    }
  });

  it('purchase-first serializes against cancellation and cancellation terminalizes the new reservation', async () => {
    const eventId = await createPublishedEvent();
    const purchaseActor = createPausedActor(eventPause(eventId, 'purchase'));
    const cancelActor = createObservedActor(eventPause(eventId, 'cancel'));
    try {
      const purchasePromise = service(purchaseActor.repository).purchaseTicket(purchaseInput(eventId));
      const purchasePid = await purchaseActor.lockAcquired;
      const cancelPromise = service(cancelActor.repository).cancelEvent({ eventId, organizerId });
      await waitUntilBlocked(cancelActor, purchasePid);
      purchaseActor.release();

      const purchase = await purchasePromise;
      await cancelPromise;
      const result = await pool.query(
        `SELECT t.status, j.state, j.terminal_reason
         FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id WHERE t.id = $1`,
        [purchase.ticketId],
      );
      expect(result.rows).toEqual([{ status: 'cancelled', state: 'cancelled', terminal_reason: 'event_cancelled' }]);
    } finally {
      purchaseActor.release();
      cancelActor.release();
      await Promise.all([purchaseActor.pool.end(), cancelActor.pool.end()]);
    }
  });

  it('cancel-first serializes against purchase and the purchase sees the terminal event', async () => {
    const eventId = await createPublishedEvent();
    const cancelActor = createPausedActor(eventPause(eventId, 'cancel'));
    const purchaseActor = createObservedActor(eventPause(eventId, 'purchase'));
    try {
      const cancelPromise = service(cancelActor.repository).cancelEvent({ eventId, organizerId });
      const cancelPid = await cancelActor.lockAcquired;
      const purchasePromise = service(purchaseActor.repository).purchaseTicket(purchaseInput(eventId));
      await waitUntilBlocked(purchaseActor, cancelPid);
      cancelActor.release();

      await cancelPromise;
      await expect(purchasePromise).rejects.toMatchObject({ code: 'event_not_available' });
      const tickets = await pool.query('SELECT count(*)::int AS count FROM tickets WHERE event_id = $1', [eventId]);
      expect(tickets.rows[0]?.count).toBe(0);
    } finally {
      cancelActor.release();
      purchaseActor.release();
      await Promise.all([cancelActor.pool.end(), purchaseActor.pool.end()]);
    }
  });

  it.each([
    { outcome: 'approved' as const, label: 'approved' },
    { outcome: 'declined' as const, label: 'declined' },
  ])('settlement-first ($label) serializes against cancellation', async ({ outcome }) => {
    const eventId = await createPublishedEvent();
    const setup = service(new TicketingRepository(pool), outcome);
    const purchase = await setup.purchaseTicket(purchaseInput(eventId));
    const settlementActor = createPausedActor(ticketPause(purchase.ticketId));
    const cancelActor = createObservedActor(eventPause(eventId, 'cancel'));
    try {
      const worker = new PaymentWorker(settlementActor.repository);
      const settlementPromise = worker.processDueJobs(eventId);
      const settlementPid = await settlementActor.lockAcquired;
      const cancelPromise = service(cancelActor.repository).cancelEvent({ eventId, organizerId });
      await waitUntilBlocked(cancelActor, settlementPid);
      settlementActor.release();

      expect(await settlementPromise).toBe(1);
      await cancelPromise;
      const state = await pool.query(
        'SELECT t.status, j.state FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id WHERE t.id = $1',
        [purchase.ticketId],
      );
      expect(state.rows).toEqual([{
        status: outcome === 'approved' ? 'refunded' : 'declined',
        state: 'completed',
      }]);
    } finally {
      settlementActor.release();
      cancelActor.release();
      await Promise.all([settlementActor.pool.end(), cancelActor.pool.end()]);
    }
  });

  it.each([
    { outcome: 'approved' as const, label: 'approved' },
    { outcome: 'declined' as const, label: 'declined' },
  ])('cancel-first ($label) makes the selected settlement candidate stale', async ({ outcome }) => {
    const eventId = await createPublishedEvent();
    const setup = service(new TicketingRepository(pool), outcome);
    const purchase = await setup.purchaseTicket(purchaseInput(eventId));
    const cancelActor = createPausedActor(eventTicketsPause(eventId));
    const settlementActor = createObservedActor(eventPause(eventId, 'payment_settlement'));
    try {
      const cancelPromise = service(cancelActor.repository).cancelEvent({ eventId, organizerId });
      const cancelPid = await cancelActor.lockAcquired;
      const worker = new PaymentWorker(settlementActor.repository);
      const settlementPromise = worker.processDueJobs(eventId);
      await waitUntilBlocked(settlementActor, cancelPid);
      cancelActor.release();

      await cancelPromise;
      expect(await settlementPromise).toBe(0);
      const state = await pool.query(
        'SELECT t.status, j.state, j.terminal_reason FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id WHERE t.id = $1',
        [purchase.ticketId],
      );
      expect(state.rows).toEqual([{ status: 'cancelled', state: 'cancelled', terminal_reason: 'event_cancelled' }]);
    } finally {
      cancelActor.release();
      settlementActor.release();
      await Promise.all([cancelActor.pool.end(), settlementActor.pool.end()]);
    }
  });

  it('check-in-first serializes against cancellation and records one historical entry', async () => {
    const eventId = await createPublishedEvent();
    const setup = service(new TicketingRepository(pool));
    const purchase = await setup.purchaseTicket(purchaseInput(eventId));
    await new PaymentWorker(new TicketingRepository(pool)).processDueJobs(eventId);
    const checkInActor = createPausedActor(checkInPause(eventId, purchase.code));
    const cancelActor = createObservedActor(eventPause(eventId, 'cancel'));
    try {
      const checkInPromise = service(checkInActor.repository).checkInTicket({ eventId, code: purchase.code });
      const checkInPid = await checkInActor.lockAcquired;
      const cancelPromise = service(cancelActor.repository).cancelEvent({ eventId, organizerId });
      await waitUntilBlocked(cancelActor, checkInPid);
      checkInActor.release();

      await expect(checkInPromise).resolves.toMatchObject({ result: 'Entrada liberada' });
      await cancelPromise;
      const state = await pool.query(
        'SELECT status, checked_in FROM tickets WHERE id = $1',
        [purchase.ticketId],
      );
      expect(state.rows).toEqual([{ status: 'refunded', checked_in: true }]);
      await expect(service(new TicketingRepository(pool)).getEventSalesSummary(eventId))
        .resolves.toMatchObject({ checkIns: 0, availableSeats: 0, refunded: 1 });
    } finally {
      checkInActor.release();
      cancelActor.release();
      await Promise.all([checkInActor.pool.end(), cancelActor.pool.end()]);
    }
  });

  it('cancel-first serializes against check-in and denies entry after commit', async () => {
    const eventId = await createPublishedEvent();
    const setup = service(new TicketingRepository(pool));
    const purchase = await setup.purchaseTicket(purchaseInput(eventId));
    await new PaymentWorker(new TicketingRepository(pool)).processDueJobs(eventId);
    const cancelActor = createPausedActor(eventTicketsPause(eventId));
    const checkInActor = createObservedActor(eventPause(eventId, 'check_in'));
    try {
      const cancelPromise = service(cancelActor.repository).cancelEvent({ eventId, organizerId });
      const cancelPid = await cancelActor.lockAcquired;
      const checkInPromise = service(checkInActor.repository).checkInTicket({ eventId, code: purchase.code });
      await waitUntilBlocked(checkInActor, cancelPid);
      cancelActor.release();

      await cancelPromise;
      await expect(checkInPromise).resolves.toEqual({ result: 'Evento cancelado' });
      const state = await pool.query('SELECT status, checked_in FROM tickets WHERE id = $1', [purchase.ticketId]);
      expect(state.rows).toEqual([{ status: 'refunded', checked_in: false }]);
    } finally {
      cancelActor.release();
      checkInActor.release();
      await Promise.all([cancelActor.pool.end(), checkInActor.pool.end()]);
    }
  });

  it('uses distinct PostgreSQL sessions for both actors and proves the waiter is blocked by the winner', async () => {
    const eventId = await createPublishedEvent();
    const winner = createPausedActor(eventPause(eventId, 'purchase'));
    const waiter = createObservedActor(eventPause(eventId, 'purchase'));
    try {
      const winnerPurchase = service(winner.repository).purchaseTicket(purchaseInput(eventId));
      const winnerPid = await winner.lockAcquired;
      const waiterPurchase = service(waiter.repository).purchaseTicket(purchaseInput(eventId));
      await waitUntilBlocked(waiter, winnerPid);
      waiter.release();
      winner.release();
      await Promise.all([winnerPurchase, waiterPurchase]);
      expect(winner.backendPids[0]).not.toBe(waiter.backendPids[0]);
    } finally {
      winner.release();
      waiter.release();
      await Promise.all([winner.pool.end(), waiter.pool.end()]);
    }
  });
});
