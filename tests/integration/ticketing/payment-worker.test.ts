import { randomInt, randomUUID } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { PaymentWorker } from '../../../src/modules/ticketing/application/payment-worker.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';
import { TicketingMetrics } from '../../../src/modules/ticketing/infrastructure/ticketing-metrics.js';
import type { PaymentOutcome } from '../../../src/modules/ticketing/domain/payment-schedule.js';
import type { TicketingRepositoryPort } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';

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
}, 30_000);

async function createPublishedEvent(capacity = 3): Promise<string> {
  const events = new EventsService(new EventsRepository(pool));
  const actor = { id: organizerId, role: 'organizer' as const };
  const created = await events.createDraft(actor, {
    name: `F03-worker-${randomUUID()}`,
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    venue: 'Worker Hall',
    capacity,
    priceCents: 12_500,
  });
  await events.publish(actor, created.id);
  eventIds.push(created.id);
  return created.id;
}

function acceleratedService(repository: TicketingRepository, outcome: PaymentOutcome): TicketingService {
  return new TicketingService(repository, {
    schedulePayment: () => ({ outcome, delayMs: 0 }),
  });
}

function startWorkerProcess(applicationName: string): {
  child: ChildProcessWithoutNullStreams;
  ready: Promise<void>;
} {
  const databaseUrl = new URL(process.env.DATABASE_URL!);
  databaseUrl.searchParams.set('application_name', applicationName);
  const child = spawn(process.execPath, [resolve('dist/src/server.js'), '--worker'], {
    env: { ...process.env, DATABASE_URL: databaseUrl.toString() },
    stdio: 'pipe',
  });
  const ready = new Promise<void>((resolveReady, rejectReady) => {
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
      if (output.includes('Payment worker is ready.')) resolveReady();
    });
    child.once('error', () => rejectReady(new Error('worker_process_failed_to_start')));
    child.once('exit', () => {
      if (!output.includes('Payment worker is ready.')) {
        rejectReady(new Error('worker_process_exited_before_ready'));
      }
    });
  });
  return { child, ready };
}

async function terminateWorkerProcess(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolveExit, rejectExit) => {
    child.once('error', rejectExit);
    child.once('exit', () => resolveExit());
    child.kill(signal);
  });
}

async function terminateWorkerDatabaseSessions(applicationName: string): Promise<void> {
  const sessions = await pool.query<{ pid: number }>(
    'SELECT pid FROM pg_stat_activity WHERE application_name = $1 AND pid <> pg_backend_pid()',
    [applicationName],
  );
  await Promise.all(sessions.rows.map(({ pid }) => pool.query('SELECT pg_terminate_backend($1)', [pid])));
}

describe('F03 payment worker', () => {
  it('settles an approved due job exactly once', async () => {
    const eventId = await createPublishedEvent();
    const repository = new TicketingRepository(pool);
    const service = acceleratedService(repository, 'approved');
    const purchase = await service.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'participant@example.test',
      cardNumber: '1111111111110001',
    });
    const worker = new PaymentWorker(repository);

    expect(await worker.processDueJobs(eventId)).toBe(1);
    expect(await worker.processDueJobs(eventId)).toBe(0);
    const result = await pool.query(
      `SELECT t.status, j.state, j.completed_at
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.id = $1`,
      [purchase.ticketId],
    );
    expect(result.rows).toEqual([{ status: 'confirmed', state: 'completed', completed_at: expect.any(Date) }]);
  });

  it('does not emit a ticket transition metric when PostgreSQL rejects settlement COMMIT', async () => {
    const eventId = await createPublishedEvent();
    const repository = new TicketingRepository(pool);
    const purchase = await acceleratedService(repository, 'approved').purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'settlement-commit-failure@example.test',
      cardNumber: '1111111111110001',
    });
    const suffix = randomUUID().replaceAll('-', '');
    const triggerName = `f03_reject_settlement_${suffix}`;
    const functionName = `f03_reject_settlement_fn_${suffix}`;
    await pool.query(`
      CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = '${purchase.ticketId}'::uuid AND NEW.status = 'confirmed' THEN
          RAISE EXCEPTION 'injected_worker_commit_failure' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE CONSTRAINT TRIGGER ${triggerName} AFTER UPDATE ON tickets
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${functionName}();
    `);
    const metrics = new TicketingMetrics();
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await expect(new PaymentWorker(repository, { metrics }).processDueJobs(eventId)).resolves.toBe(0);
      expect(metrics.snapshot().filter((metric) => metric.name === 'ticket_state_transition_total')).toEqual([]);
      const state = await pool.query<{ status: string; state: string }>(
        `SELECT t.status, j.state FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
         WHERE t.id = $1`,
        [purchase.ticketId],
      );
      expect(state.rows).toEqual([{ status: 'pending', state: 'pending' }]);
    } finally {
      errorLog.mockRestore();
      await pool.query(`DROP TRIGGER ${triggerName} ON tickets`);
      await pool.query(`DROP FUNCTION ${functionName}()`);
    }
  });

  it('settles a declined due job and releases the occupied seat', async () => {
    const eventId = await createPublishedEvent();
    const repository = new TicketingRepository(pool);
    const service = acceleratedService(repository, 'declined');
    const purchase = await service.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'participant@example.test',
      cardNumber: '1111111111110002',
    });
    const worker = new PaymentWorker(repository);

    expect(await worker.processDueJobs(eventId)).toBe(1);
    const result = await pool.query(
      `SELECT t.status, j.state,
              (SELECT count(*) FROM tickets WHERE event_id = $2 AND status IN ('pending', 'confirmed'))::int AS occupied
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.id = $1`,
      [purchase.ticketId, eventId],
    );
    expect(result.rows).toEqual([{ status: 'declined', state: 'completed', occupied: 0 }]);
  });

  it('honors default quick and slow payment windows without settling a slow job early', async () => {
    const eventId = await createPublishedEvent(4);
    const repository = new TicketingRepository(pool);
    const service = new TicketingService(repository);
    const purchases = new Map<string, { ticketId: string; responseAt: number }>();
    for (const [label, cardNumber] of [
      ['quick-approved', '1111111111110001'],
      ['quick-declined', '1111111111110002'],
      ['slow-approved', '1111111111110003'],
      ['slow-declined', '1111111111110004'],
    ]) {
      const purchase = await service.purchaseTicket({
        eventId,
        channel: 'storefront',
        participantUserId: participantId,
        buyerEmail: `${label}@example.test`,
        cardNumber,
      });
      purchases.set(label, { ticketId: purchase.ticketId, responseAt: performance.now() });
    }
    const schedules = await pool.query<{
      ticket_id: string;
      outcome: string;
      delay_ms: number;
    }>(
      `SELECT t.id AS ticket_id, j.outcome,
              (extract(epoch FROM (j.due_at - j.created_at)) * 1000)::int AS delay_ms
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.id = ANY($1::uuid[])`,
      [[...purchases.values()].map(({ ticketId }) => ticketId)],
    );
    const scheduleByTicket = new Map(schedules.rows.map((row) => [row.ticket_id, row]));
    for (const [label, outcome, minimumMs, maximumMs] of [
      ['quick-approved', 'approved', 2_000, 5_000],
      ['quick-declined', 'declined', 2_000, 5_000],
      ['slow-approved', 'approved', 30_000, 40_000],
      ['slow-declined', 'declined', 30_000, 40_000],
    ] as const) {
      const ticketId = purchases.get(label)!.ticketId;
      const schedule = scheduleByTicket.get(ticketId)!;
      expect(schedule.outcome).toBe(outcome);
      expect(schedule.delay_ms).toBeGreaterThanOrEqual(minimumMs);
      expect(schedule.delay_ms).toBeLessThanOrEqual(maximumMs);
    }

    const worker = new PaymentWorker(repository, { pollIntervalMs: 20, eventIdFilter: eventId });
    worker.start();
    try {
      const quickBeforeDue = await pool.query<{ id: string; status: string; due: boolean }>(
        `SELECT t.id, t.status, j.due_at > clock_timestamp() AS due
         FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
         WHERE t.id = ANY($1::uuid[])`,
        [[purchases.get('quick-approved')!.ticketId, purchases.get('quick-declined')!.ticketId]],
      );
      expect(quickBeforeDue.rows).toHaveLength(2);
      expect(quickBeforeDue.rows.every((ticket) => ticket.status === 'pending' && ticket.due)).toBe(true);

      await vi.waitFor(async () => {
        const quickTickets = await pool.query<{ id: string; status: string }>(
          'SELECT id, status FROM tickets WHERE id = ANY($1::uuid[])',
          [[purchases.get('quick-approved')!.ticketId, purchases.get('quick-declined')!.ticketId]],
        );
        const statuses = new Map(quickTickets.rows.map((ticket) => [ticket.id, ticket.status]));
        expect(statuses.get(purchases.get('quick-approved')!.ticketId)).toBe('confirmed');
        expect(statuses.get(purchases.get('quick-declined')!.ticketId)).toBe('declined');
      }, { interval: 20, timeout: 5_000 });
      expect(performance.now() - purchases.get('quick-approved')!.responseAt).toBeLessThanOrEqual(5_000);
      expect(performance.now() - purchases.get('quick-declined')!.responseAt).toBeLessThanOrEqual(5_000);

      const slowResponseAt = Math.min(
        purchases.get('slow-approved')!.responseAt,
        purchases.get('slow-declined')!.responseAt,
      );
      const waitUntilThirtySeconds = Math.max(0, 30_100 - (performance.now() - slowResponseAt));
      await new Promise<void>((resolveTimer) => setTimeout(resolveTimer, waitUntilThirtySeconds));
      const slowBeforeDue = await pool.query<{ id: string; status: string; due: boolean }>(
        `SELECT t.id, t.status, j.due_at > clock_timestamp() AS due
         FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id WHERE t.id = ANY($1::uuid[])`,
        [[purchases.get('slow-approved')!.ticketId, purchases.get('slow-declined')!.ticketId]],
      );
      expect(slowBeforeDue.rows).toHaveLength(2);
      expect(slowBeforeDue.rows.every((ticket) => ticket.status === 'pending' && ticket.due)).toBe(true);

      await vi.waitFor(async () => {
        const slowTickets = await pool.query<{ id: string; status: string }>(
          'SELECT id, status FROM tickets WHERE id = ANY($1::uuid[])',
          [[purchases.get('slow-approved')!.ticketId, purchases.get('slow-declined')!.ticketId]],
        );
        const statuses = new Map(slowTickets.rows.map((ticket) => [ticket.id, ticket.status]));
        expect(statuses.get(purchases.get('slow-approved')!.ticketId)).toBe('confirmed');
        expect(statuses.get(purchases.get('slow-declined')!.ticketId)).toBe('declined');
      }, { interval: 20, timeout: 10_000 });
      for (const label of ['slow-approved', 'slow-declined'] as const) {
        const slowElapsedMs = performance.now() - purchases.get(label)!.responseAt;
        expect(slowElapsedMs).toBeGreaterThanOrEqual(30_000);
        expect(slowElapsedMs).toBeLessThanOrEqual(40_000);
      }
    } finally {
      await worker.stop();
    }
  }, 50_000);

  it('revalidates a candidate selected before cancellation and never applies its late outcome', async () => {
    const eventId = await createPublishedEvent();
    const repository = new TicketingRepository(pool);
    const service = acceleratedService(repository, 'approved');
    const purchase = await service.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'participant@example.test',
      cardNumber: '1111111111110001',
    });

    let releaseCandidate!: () => void;
    let selectedCandidate!: () => void;
    const candidateIsSelected = new Promise<void>((resolve) => { selectedCandidate = resolve; });
    const allowProcessing = new Promise<void>((resolve) => { releaseCandidate = resolve; });
    const worker = new PaymentWorker(repository, {
      beforeProcessCandidate: async (candidate) => {
        if (candidate.eventId !== eventId) return;
        selectedCandidate();
        await allowProcessing;
      },
    });
    const processing = worker.processDueJobs(eventId);
    await candidateIsSelected;
    await service.cancelEvent({ eventId, organizerId });
    releaseCandidate();

    expect(await processing).toBe(0);
    const result = await pool.query(
      `SELECT t.status, j.state, j.terminal_reason
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.id = $1`,
      [purchase.ticketId],
    );
    expect(result.rows).toEqual([{ status: 'cancelled', state: 'cancelled', terminal_reason: 'event_cancelled' }]);
  });

  it('lets two workers process the same selected candidate with exactly one settlement', async () => {
    const eventId = await createPublishedEvent();
    const purchase = await acceleratedService(new TicketingRepository(pool), 'approved').purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'participant@example.test',
      cardNumber: '1111111111110001',
    });
    const workerDatabaseA = new Pool({ connectionString: process.env.DATABASE_URL });
    const workerDatabaseB = new Pool({ connectionString: process.env.DATABASE_URL });
    let selectedCount = 0;
    let releaseCandidates!: () => void;
    let bothCandidatesSelected!: () => void;
    const candidatesSelected = new Promise<void>((resolve) => { bothCandidatesSelected = resolve; });
    const releaseBarrier = new Promise<void>((resolve) => { releaseCandidates = resolve; });
    const beforeProcessCandidate = async (candidate: { readonly eventId: string }) => {
      if (candidate.eventId !== eventId) return;
      selectedCount += 1;
      if (selectedCount === 2) bothCandidatesSelected();
      await releaseBarrier;
    };
    const workerA = new PaymentWorker(new TicketingRepository(workerDatabaseA), { beforeProcessCandidate });
    const workerB = new PaymentWorker(new TicketingRepository(workerDatabaseB), { beforeProcessCandidate });

    try {
      const processingA = workerA.processDueJobs(eventId);
      const processingB = workerB.processDueJobs(eventId);
      await candidatesSelected;
      releaseCandidates();
      const processed = await Promise.all([processingA, processingB]);

      expect(processed.reduce((sum, count) => sum + count, 0)).toBe(1);
      const result = await pool.query<{ status: string; state: string }>(
        `SELECT t.status, j.state FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
         WHERE t.id = $1`,
        [purchase.ticketId],
      );
      expect(result.rows).toEqual([{ status: 'confirmed', state: 'completed' }]);
    } finally {
      releaseCandidates();
      await Promise.all([workerDatabaseA.end(), workerDatabaseB.end()]);
    }
  });

  it('continues the batch after one candidate fails and leaves that job retryable', async () => {
    const eventId = await createPublishedEvent();
    const service = acceleratedService(new TicketingRepository(pool), 'approved');
    const purchases = await Promise.all([
      service.purchaseTicket({
        eventId,
        channel: 'storefront',
        participantUserId: participantId,
        buyerEmail: 'first@example.test',
        cardNumber: '1111111111110001',
      }),
      service.purchaseTicket({
        eventId,
        channel: 'storefront',
        participantUserId: participantId,
        buyerEmail: 'second@example.test',
        cardNumber: '1111111111110001',
      }),
    ]);
    const baseRepository = new TicketingRepository(pool);
    const candidates = await baseRepository.listDuePaymentJobs(100);
    const firstCandidate = candidates.find((candidate) => candidate.eventId === eventId)!;
    const failingRepository = new Proxy(baseRepository, {
      get(target, property) {
        if (property === 'updateTicketStatus') {
          return async (client: Parameters<TicketingRepositoryPort['updateTicketStatus']>[0], ticketId: string, from: 'pending', to: 'confirmed' | 'declined') => {
            if (ticketId === firstCandidate.ticketId) throw new Error('injected_settlement_failure');
            return target.updateTicketStatus(client, ticketId, from, to);
          };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }) as TicketingRepositoryPort;
    const worker = new PaymentWorker(failingRepository);
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await expect(worker.processDueJobs(eventId)).resolves.toBe(1);
      const states = await pool.query<{ id: string; status: string; state: string }>(
        `SELECT t.id, t.status, j.state FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
         WHERE t.id = ANY($1::uuid[])`,
        [[...purchases.map((purchase) => purchase.ticketId)]],
      );
      const byId = new Map(states.rows.map((row) => [row.id, row]));
      expect(byId.get(firstCandidate.ticketId)).toMatchObject({ status: 'pending', state: 'pending' });
      const otherTicketId = purchases.find((purchase) => purchase.ticketId !== firstCandidate.ticketId)!.ticketId;
      expect(byId.get(otherTicketId)).toMatchObject({ status: 'confirmed', state: 'completed' });
      expect(errorLog).toHaveBeenCalledWith(
        'Payment worker candidate failed; it will be retried on a later poll.',
        { errorCode: 'injected_settlement_failure' },
      );
      expect(await new PaymentWorker(baseRepository).processDueJobs(eventId)).toBe(1);
      const recovered = await pool.query<{ status: string; state: string }>(
        `SELECT t.status, j.state FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
         WHERE t.id = $1`,
        [firstCandidate.ticketId],
      );
      expect(recovered.rows).toEqual([{ status: 'confirmed', state: 'completed' }]);
    } finally {
      errorLog.mockRestore();
    }
  });

  it('recovers persisted due jobs on worker startup and exposes recovery metrics', async () => {
    const eventId = await createPublishedEvent();
    const repository = new TicketingRepository(pool);
    const service = acceleratedService(repository, 'approved');
    const purchase = await service.purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'participant@example.test',
      cardNumber: '1111111111110001',
    });
    const metrics = new TicketingMetrics();
    const worker = new PaymentWorker(repository, { pollIntervalMs: 10, metrics, eventIdFilter: eventId });
    worker.start();
    await vi.waitFor(async () => {
      const state = await pool.query<{ status: string }>('SELECT status FROM tickets WHERE id = $1', [purchase.ticketId]);
      expect(state.rows[0]?.status).toBe('confirmed');
    }, { interval: 10, timeout: 1_000 });
    await worker.stop();

    expect(metrics.snapshot()).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'payment_worker_recovery_total', type: 'counter', value: 1 }),
      expect.objectContaining({ name: 'payment_job_pending', type: 'gauge', value: expect.any(Number) }),
    ]));
  });

  it('rolls back a worker crash before commit and settles the same persisted job after process restart', async () => {
    const eventId = await createPublishedEvent();
    const repository = new TicketingRepository(pool);
    const purchase = await acceleratedService(repository, 'approved').purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'crash-recovery@example.test',
      cardNumber: '1111111111110001',
    });
    const suffix = randomUUID().replaceAll('-', '');
    const triggerName = `f03_hold_ticket_${suffix}`;
    const functionName = `f03_hold_status_${suffix}`;
    const lockKeyA = randomInt(1, 2_000_000_000);
    const lockKeyB = randomInt(1, 2_000_000_000);
    const applicationName = `f03-crash-${suffix}`;
    const blocker = await pool.connect();
    let firstWorker: ChildProcessWithoutNullStreams | undefined;
    let retryWorker: ChildProcessWithoutNullStreams | undefined;
    let triggerInstalled = false;

    try {
      const blockerIdentity = await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const blockerPid = blockerIdentity.rows[0]!.pid;
      await blocker.query('SELECT pg_advisory_lock($1, $2)', [lockKeyA, lockKeyB]);
      await pool.query(`
        CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.id = '${purchase.ticketId}'::uuid THEN
            PERFORM pg_advisory_xact_lock(${lockKeyA}, ${lockKeyB});
          END IF;
          RETURN NEW;
        END;
        $$;
        CREATE TRIGGER ${triggerName} BEFORE UPDATE OF status ON tickets
        FOR EACH ROW EXECUTE FUNCTION ${functionName}();
      `);
      triggerInstalled = true;

      const firstProcess = startWorkerProcess(applicationName);
      firstWorker = firstProcess.child;
      await firstProcess.ready;
      await vi.waitFor(async () => {
        const blocked = await pool.query<{
          pid: number;
          wait_event_type: string | null;
          blocking_pids: number[];
          application_name: string;
          query: string;
        }>(
          `SELECT pid, wait_event_type, pg_blocking_pids(pid) AS blocking_pids, application_name, query
           FROM pg_stat_activity
           WHERE application_name = $1 AND state = 'active'`,
          [applicationName],
        );
        const waiter = blocked.rows.find((row) => row.wait_event_type === 'Lock'
          && row.blocking_pids.includes(blockerPid));
        expect(waiter, `worker activity: ${JSON.stringify(blocked.rows)}`).toBeDefined();
      }, { interval: 10, timeout: 5_000 });

      await terminateWorkerProcess(firstWorker, 'SIGKILL');
      firstWorker = undefined;
      await terminateWorkerDatabaseSessions(applicationName);
      await vi.waitFor(async () => {
        const activeWorker = await pool.query(
          'SELECT 1 FROM pg_stat_activity WHERE application_name = $1',
          [applicationName],
        );
        expect(activeWorker.rowCount).toBe(0);
      }, { interval: 10, timeout: 5_000 });

      const rolledBack = await pool.query<{ status: string; state: string }>(
        `SELECT t.status, j.state FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
         WHERE t.id = $1`,
        [purchase.ticketId],
      );
      expect(rolledBack.rows).toEqual([{ status: 'pending', state: 'pending' }]);

      await pool.query(`DROP TRIGGER ${triggerName} ON tickets`);
      await pool.query(`DROP FUNCTION ${functionName}()`);
      triggerInstalled = false;

      const retryProcess = startWorkerProcess(`${applicationName}-retry`);
      retryWorker = retryProcess.child;
      await retryProcess.ready;
      await vi.waitFor(async () => {
        const settled = await pool.query<{ status: string; state: string }>(
          `SELECT t.status, j.state FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
           WHERE t.id = $1`,
          [purchase.ticketId],
        );
        expect(settled.rows).toEqual([{ status: 'confirmed', state: 'completed' }]);
      }, { interval: 10, timeout: 5_000 });
      await terminateWorkerProcess(retryWorker, 'SIGTERM');
      retryWorker = undefined;
    } finally {
      if (firstWorker) await terminateWorkerProcess(firstWorker, 'SIGKILL');
      if (retryWorker) await terminateWorkerProcess(retryWorker, 'SIGTERM');
      await blocker.query('SELECT pg_advisory_unlock($1, $2)', [lockKeyA, lockKeyB]).catch(() => undefined);
      await terminateWorkerDatabaseSessions(applicationName).catch(() => undefined);
      await terminateWorkerDatabaseSessions(`${applicationName}-retry`).catch(() => undefined);
      if (firstWorker || retryWorker) {
        await vi.waitFor(async () => {
          const activeWorker = await pool.query(
            'SELECT 1 FROM pg_stat_activity WHERE application_name = $1 OR application_name = $2',
            [applicationName, `${applicationName}-retry`],
          );
          expect(activeWorker.rowCount).toBe(0);
        }, { interval: 10, timeout: 5_000 }).catch(() => undefined);
      }
      if (triggerInstalled) {
        await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON tickets`);
        await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
      }
      blocker.release();
    }
  }, 30_000);

  it('keeps a committed settlement terminal across worker process restart and redelivery', async () => {
    const eventId = await createPublishedEvent();
    const purchase = await acceleratedService(new TicketingRepository(pool), 'declined').purchaseTicket({
      eventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'post-commit-restart@example.test',
      cardNumber: '1111111111110002',
    });
    const suffix = randomUUID().replaceAll('-', '');
    const firstApplicationName = `f03-post-commit-${suffix}`;
    const firstProcess = startWorkerProcess(firstApplicationName);
    await firstProcess.ready;
    let firstWorker: ChildProcessWithoutNullStreams | undefined = firstProcess.child;
    let restartedWorker: ChildProcessWithoutNullStreams | undefined;

    try {
      await vi.waitFor(async () => {
        const settled = await pool.query<{ status: string; state: string; completed_at: Date | null }>(
          `SELECT t.status, j.state, j.completed_at
           FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id WHERE t.id = $1`,
          [purchase.ticketId],
        );
        expect(settled.rows).toEqual([{ status: 'declined', state: 'completed', completed_at: expect.any(Date) }]);
      }, { interval: 10, timeout: 5_000 });
      const committedState = await pool.query<{ status: string; state: string; completed_at: Date }>(
        `SELECT t.status, j.state, j.completed_at
         FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id WHERE t.id = $1`,
        [purchase.ticketId],
      );

      await terminateWorkerProcess(firstWorker, 'SIGKILL');
      firstWorker = undefined;
      const retryProcess = startWorkerProcess(`${firstApplicationName}-retry`);
      restartedWorker = retryProcess.child;
      await retryProcess.ready;
      await new Promise<void>((resolveTimer) => setTimeout(resolveTimer, 250));

      const afterRestart = await pool.query<{ status: string; state: string; completed_at: Date }>(
        `SELECT t.status, j.state, j.completed_at
         FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id WHERE t.id = $1`,
        [purchase.ticketId],
      );
      expect(afterRestart.rows).toEqual(committedState.rows);
      expect(afterRestart.rows).toEqual([{ status: 'declined', state: 'completed', completed_at: expect.any(Date) }]);
    } finally {
      if (firstWorker) await terminateWorkerProcess(firstWorker, 'SIGKILL');
      if (restartedWorker) await terminateWorkerProcess(restartedWorker, 'SIGTERM');
      await terminateWorkerDatabaseSessions(firstApplicationName).catch(() => undefined);
      await terminateWorkerDatabaseSessions(`${firstApplicationName}-retry`).catch(() => undefined);
    }
  }, 20_000);
});
