import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingMetrics } from '../../../src/modules/ticketing/infrastructure/ticketing-metrics.js';
import type { TicketingRepositoryPort } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';
import { requireAuthenticated } from '../../../src/modules/identity/auth-middleware.js';

function csrfFrom(html: string): string {
  const token = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
  if (!token) throw new Error('test form did not contain CSRF token');
  return token;
}

let eventId: string;
let ticketId: string;
let jobId: string;
let code: string;
let purchaseEventId: string;
let draftEventId: string;
let organizerId: string;
let participantId: string;

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);

  const organizer = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1',
    ['organizador-a@catraca.local'],
  );
  organizerId = organizer.rows[0]!.id;
  const participant = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1 AND role = \'participant\'',
    ['participante@catraca.local'],
  );
  participantId = participant.rows[0]!.id;

  const events = new EventsService(new EventsRepository(pool));
  const eventInput = {
    name: `F03-purchase-${randomUUID()}`,
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    venue: 'Purchase Hall',
    capacity: 30,
    priceCents: 10_000,
  };
  const publishedEvent = await events.createDraft({ id: organizerId, role: 'organizer' }, eventInput);
  await events.publish({ id: organizerId, role: 'organizer' }, publishedEvent.id);
  purchaseEventId = publishedEvent.id;

  const draftEvent = await events.createDraft({ id: organizerId, role: 'organizer' }, {
    ...eventInput,
    name: `F03-draft-${randomUUID()}`,
  });
  draftEventId = draftEvent.id;

  eventId = randomUUID();
  await pool.query(
    `INSERT INTO events (id, organizer_id, name, starts_at, venue, capacity, price_cents, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'published')`,
    [eventId, organizerId, `F03-schema-${eventId}`, new Date(Date.now() + 86_400_000), 'Schema Hall', 3, 10_000],
  );

  ticketId = randomUUID();
  jobId = randomUUID();
  code = `F03-${randomUUID()}`;
  await pool.query(
    `INSERT INTO tickets (id, event_id, buyer_email, channel, code, status, price_paid_cents)
     VALUES ($1, $2, $3, 'partner', $4, 'pending', 10000)`,
    [ticketId, eventId, 'buyer@example.test', code],
  );
  await pool.query(
    `INSERT INTO payment_jobs (id, ticket_id, state, outcome, due_at)
     VALUES ($1, $2, 'pending', 'approved', clock_timestamp() + interval '1 minute')`,
    [jobId, ticketId],
  );
});

afterAll(async () => {
  const ticketingSchema = await pool.query<{ ready: boolean }>(
    "SELECT to_regclass('public.payment_jobs') IS NOT NULL AS ready",
  );
  if (ticketId && ticketingSchema.rows[0]?.ready) {
    await pool.query('DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = $1)', [eventId]);
    await pool.query('DELETE FROM tickets WHERE event_id = $1', [eventId]);
  }
  if (ticketingSchema.rows[0]?.ready && purchaseEventId) {
    await pool.query(
      'DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = ANY($1::uuid[]))',
      [[purchaseEventId, draftEventId]],
    );
    await pool.query('DELETE FROM tickets WHERE event_id = ANY($1::uuid[])', [[purchaseEventId, draftEventId]]);
  }
  if (eventId) await pool.query('DELETE FROM events WHERE id = $1', [eventId]);
  if (purchaseEventId) await pool.query('DELETE FROM events WHERE id = $1', [purchaseEventId]);
  if (draftEventId) await pool.query('DELETE FROM events WHERE id = $1', [draftEventId]);
  await closePool();
});

describe('F03 ticket and payment-job schema', () => {
  it('creates a partner ticket and one pending job without storing card data', async () => {
    const result = await pool.query(
      `SELECT t.channel, t.participant_user_id, t.status, t.checked_in, t.price_paid_cents,
              j.state, j.outcome, j.due_at,
              to_jsonb(t) ? 'card_number' AS has_card_number
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.id = $1`,
      [ticketId],
    );
    expect(result.rows).toEqual([
      expect.objectContaining({
        channel: 'partner',
        participant_user_id: null,
        status: 'pending',
        checked_in: false,
        price_paid_cents: 10_000,
        state: 'pending',
        outcome: 'approved',
        has_card_number: false,
      }),
    ]);
  });

  it('enforces ticket channel, status, positive price, and unique code', async () => {
    await expect(
      pool.query(
        `INSERT INTO tickets (event_id, participant_user_id, buyer_email, channel, code, status, price_paid_cents)
         VALUES ($1, NULL, 'buyer@example.test', 'storefront', $2, 'pending', 10000)`,
        [eventId, `F03-${randomUUID()}`],
      ),
    ).rejects.toThrow();

    await expect(
      pool.query(
        `INSERT INTO tickets (event_id, buyer_email, channel, code, status, price_paid_cents)
         VALUES ($1, 'buyer@example.test', 'partner', $2, 'unknown', 10000)`,
        [eventId, `F03-${randomUUID()}`],
      ),
    ).rejects.toThrow();

    await expect(
      pool.query(
        `INSERT INTO tickets (event_id, buyer_email, channel, code, status, price_paid_cents)
         VALUES ($1, 'buyer@example.test', 'partner', $2, 'pending', 0)`,
        [eventId, `F03-${randomUUID()}`],
      ),
    ).rejects.toThrow();

    await expect(
      pool.query(
        `INSERT INTO tickets (event_id, buyer_email, channel, code, status, price_paid_cents)
         VALUES ($1, 'buyer@example.test', 'partner', $2, 'pending', 10000)`,
        [eventId, code],
      ),
    ).rejects.toThrow();
  });

  it('enforces one job per ticket and immutable outcome and due time', async () => {
    await expect(
      pool.query(
        `INSERT INTO payment_jobs (ticket_id, state, outcome, due_at)
         VALUES ($1, 'pending', 'declined', clock_timestamp() + interval '1 minute')`,
        [ticketId],
      ),
    ).rejects.toThrow();

    await expect(pool.query("UPDATE payment_jobs SET outcome = 'declined' WHERE id = $1", [jobId])).rejects.toThrow(
      'payment_job_immutable_fields',
    );
    await expect(
      pool.query("UPDATE payment_jobs SET due_at = due_at + interval '1 second' WHERE id = $1", [jobId]),
    ).rejects.toThrow('payment_job_immutable_fields');
    await expect(
      pool.query(
        "UPDATE payment_jobs SET state = 'cancelled', cancelled_at = clock_timestamp(), terminal_reason = NULL WHERE id = $1",
        [jobId],
      ),
    ).rejects.toThrow();
  });

  it('creates a pending ticket and payment job through the shared service using F01 and F02 identities', async () => {
    const service = new TicketingService(new TicketingRepository(pool));
    const before = await pool.query<{ count: string }>(
      'SELECT count(*) FROM tickets WHERE event_id = $1',
      [purchaseEventId],
    );

    const result = await service.purchaseTicket({
      eventId: purchaseEventId,
      channel: 'storefront',
      participantUserId: participantId,
      buyerEmail: 'participant@example.test',
      cardNumber: '1111111111110001',
    });

    const persisted = await pool.query(
      `SELECT t.participant_user_id, t.status, t.price_paid_cents, t.code,
              j.state, j.outcome, j.due_at,
              to_jsonb(t) ? 'card_number' AS has_card_number
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.id = $1`,
      [result.ticketId],
    );
    expect(result).toMatchObject({ eventId: purchaseEventId, status: 'pending', pricePaidCents: 10_000 });
    expect(result.code).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain('1111111111110001');
    expect(persisted.rows).toEqual([
      expect.objectContaining({
        participant_user_id: participantId,
        status: 'pending',
        price_paid_cents: 10_000,
        code: result.code,
        state: 'pending',
        outcome: 'approved',
        has_card_number: false,
      }),
    ]);
    expect(Number(before.rows[0]!.count)).toBe(0);
  });

  it('derives the storefront participant from a real F01 login session before calling the shared service', async () => {
    const app = createApp({ database: pool });
    app.post('/__test/purchase', requireAuthenticated, async (req, res) => {
      const result = await app.locals.ticketing.service.purchaseTicket({
        eventId: req.body.eventId,
        channel: 'storefront',
        participantUserId: req.authPrincipal?.userId,
        buyerEmail: req.body.buyerEmail,
        cardNumber: req.body.cardNumber,
      });
      res.status(202).json(result);
    });
    const client = request.agent(app);
    const loginPage = await client.get('/login').expect(200);
    await client
      .post('/login')
      .type('form')
      .send({
        _csrf: csrfFrom(loginPage.text),
        email: 'participante@catraca.local',
        password: 'CatracaParticipante!2026',
      })
      .expect(303);
    const authenticatedForm = await client.get('/login').expect(200);
    const response = await client
      .post('/__test/purchase')
      .type('form')
      .send({
        _csrf: csrfFrom(authenticatedForm.text),
        eventId: purchaseEventId,
        buyerEmail: 'participant@example.test',
        cardNumber: '1111111111110001',
      })
      .expect(202);

    const persisted = await pool.query<{
      participant_user_id: string;
      status: string;
      response_before_due: boolean;
    }>(
      `SELECT t.participant_user_id, t.status, j.due_at > clock_timestamp() AS response_before_due
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id WHERE t.id = $1`,
      [response.body.ticketId],
    );
    expect(persisted.rows).toEqual([{
      participant_user_id: participantId,
      status: 'pending',
      response_before_due: true,
    }]);

    const anonymousClient = request.agent(app);
    const anonymousLoginPage = await anonymousClient.get('/login').expect(200);
    await anonymousClient
      .post('/__test/purchase')
      .type('form')
      .send({
        _csrf: csrfFrom(anonymousLoginPage.text),
        eventId: purchaseEventId,
        buyerEmail: 'anonymous@example.test',
        cardNumber: '1111111111110001',
      })
      .expect(401);
    const anonymousPurchases = await pool.query<{ tickets: number; jobs: number }>(
      `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = $1 AND buyer_email = 'anonymous@example.test') AS tickets,
              (SELECT count(*)::int FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id
               WHERE t.event_id = $1 AND t.buyer_email = 'anonymous@example.test') AS jobs`,
      [purchaseEventId],
    );
    expect(anonymousPurchases.rows).toEqual([{ tickets: 0, jobs: 0 }]);
  });

  it('does not associate a partner ticket with a participant by matching buyer email', async () => {
    const service = new TicketingService(new TicketingRepository(pool));
    const purchase = await service.purchaseTicket({
      eventId: purchaseEventId,
      channel: 'partner',
      buyerEmail: 'participante@catraca.local',
      cardNumber: '1111111111110001',
    });
    const ticket = await service.getTicket(purchase.ticketId);

    expect(ticket).toMatchObject({
      channel: 'partner',
      participantUserId: null,
      buyerEmail: 'participante@catraca.local',
      status: 'pending',
    });
  });

  it('retries a real unique-code collision and creates only one ticket and job', async () => {
    const candidateCodes = [code, 'B'.repeat(32)];
    const service = new TicketingService(new TicketingRepository(pool), {
      generateTicketCode: () => candidateCodes.shift() ?? 'C'.repeat(32),
    });
    const purchase = await service.purchaseTicket({
      eventId: purchaseEventId,
      channel: 'partner',
      buyerEmail: 'collision-retry@example.test',
      cardNumber: '1111111111110001',
    });
    const persisted = await pool.query<{ code: string; tickets: number; jobs: number }>(
      `SELECT t.code,
              (SELECT count(*)::int FROM tickets WHERE id = $1) AS tickets,
              (SELECT count(*)::int FROM payment_jobs WHERE ticket_id = $1) AS jobs
       FROM tickets t WHERE t.id = $1`,
      [purchase.ticketId],
    );

    expect(purchase.code).toBe('B'.repeat(32));
    expect(persisted.rows).toEqual([{ code: 'B'.repeat(32), tickets: 1, jobs: 1 }]);
  });

  it('rejects invalid identity, card, and unpublished events without reserving a ticket or job', async () => {
    const service = new TicketingService(new TicketingRepository(pool));
    const before = await pool.query<{ tickets: string; jobs: string }>(
      `SELECT (SELECT count(*) FROM tickets WHERE event_id = $1) AS tickets,
              (SELECT count(*) FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id WHERE t.event_id = $1) AS jobs`,
      [purchaseEventId],
    );
    const validBase = {
      eventId: purchaseEventId,
      channel: 'storefront' as const,
      participantUserId: participantId,
      buyerEmail: 'participant@example.test',
      cardNumber: '1111111111110001',
    };

    await expect(service.purchaseTicket({ ...validBase, participantUserId: '00000000-0000-4000-8000-000000000001' }))
      .rejects.toMatchObject({ code: 'invalid_purchase' });
    await expect(service.purchaseTicket({ ...validBase, participantUserId: undefined }))
      .rejects.toMatchObject({ code: 'invalid_purchase' });
    await expect(service.purchaseTicket({ ...validBase, buyerEmail: 'not-an-email' }))
      .rejects.toMatchObject({ code: 'invalid_purchase' });
    await expect(service.purchaseTicket({ ...validBase, cardNumber: '111111111111000X' }))
      .rejects.toMatchObject({ code: 'invalid_purchase' });
    await expect(service.purchaseTicket({ ...validBase, cardNumber: '111111111110001' }))
      .rejects.toMatchObject({ code: 'invalid_purchase' });
    await expect(service.purchaseTicket({ ...validBase, cardNumber: '11111111111110001' }))
      .rejects.toMatchObject({ code: 'invalid_purchase' });
    await expect(service.purchaseTicket({
      ...validBase,
      channel: 'partner',
      participantUserId: participantId,
    })).rejects.toMatchObject({ code: 'invalid_purchase' });
    await expect(service.purchaseTicket({ ...validBase, eventId: draftEventId }))
      .rejects.toMatchObject({ code: 'event_not_available' });
    const eventService = new EventsService(new EventsRepository(pool));
    await eventService.publish({ id: organizerId, role: 'organizer' }, draftEventId);
    await expect(service.purchaseTicket({ ...validBase, eventId: draftEventId }))
      .resolves.toMatchObject({ eventId: draftEventId, status: 'pending' });
    await expect(service.purchaseTicket({ ...validBase, eventId: randomUUID() }))
      .rejects.toMatchObject({ code: 'event_not_available' });

    const events = eventService;
    const actor = { id: organizerId, role: 'organizer' as const };
    const cancelledEvent = await events.createDraft(actor, {
      name: `F03-cancelled-purchase-${randomUUID()}`,
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      venue: 'Cancelled Hall',
      capacity: 1,
      priceCents: 10_000,
    });
    await events.publish(actor, cancelledEvent.id);
    await service.cancelEvent({ eventId: cancelledEvent.id, organizerId });
    try {
      await expect(service.purchaseTicket({ ...validBase, eventId: cancelledEvent.id }))
        .rejects.toMatchObject({ code: 'event_not_available' });
      const cancelledEventTickets = await pool.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM tickets WHERE event_id = $1',
        [cancelledEvent.id],
      );
      expect(cancelledEventTickets.rows).toEqual([{ count: 0 }]);
    } finally {
      await pool.query('DELETE FROM events WHERE id = $1', [cancelledEvent.id]);
    }

    const after = await pool.query<{ tickets: string; jobs: string }>(
      `SELECT (SELECT count(*) FROM tickets WHERE event_id = $1) AS tickets,
              (SELECT count(*) FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id WHERE t.event_id = $1) AS jobs`,
      [purchaseEventId],
    );
    expect(after.rows).toEqual(before.rows);
  });

  it('rolls back the ticket when payment-job insertion fails and leaves the seat available', async () => {
    const baseRepository = new TicketingRepository(pool);
    const failingRepository = new Proxy(baseRepository, {
      get(target, property) {
        if (property === 'insertPaymentJob') {
          return async () => { throw new Error('injected_payment_job_insert_failure'); };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }) as TicketingRepositoryPort;
    const input = {
      eventId: purchaseEventId,
      channel: 'storefront' as const,
      participantUserId: participantId,
      buyerEmail: 'participant@example.test',
      cardNumber: '1111111111110001',
    };
    const before = await pool.query<{ tickets: number; jobs: number }>(
      `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = $1) AS tickets,
              (SELECT count(*)::int FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id WHERE t.event_id = $1) AS jobs`,
      [purchaseEventId],
    );

    await expect(new TicketingService(failingRepository).purchaseTicket(input))
      .rejects.toThrow('injected_payment_job_insert_failure');

    const afterFailure = await pool.query<{ tickets: number; jobs: number }>(
      `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = $1) AS tickets,
              (SELECT count(*)::int FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id WHERE t.event_id = $1) AS jobs`,
      [purchaseEventId],
    );
    expect(afterFailure.rows).toEqual(before.rows);

    await expect(new TicketingService(baseRepository).purchaseTicket(input)).resolves.toMatchObject({ status: 'pending' });
    const afterRetry = await pool.query<{ tickets: number; jobs: number }>(
      `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = $1) AS tickets,
              (SELECT count(*)::int FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id WHERE t.event_id = $1) AS jobs`,
      [purchaseEventId],
    );
    expect(afterRetry.rows).toEqual([{ tickets: before.rows[0]!.tickets + 1, jobs: before.rows[0]!.jobs + 1 }]);
  });

  it('rolls back ticket and job when PostgreSQL rejects COMMIT and leaves the seat available', async () => {
    const suffix = randomUUID().replaceAll('-', '');
    const triggerName = `f03_reject_commit_${suffix}`;
    const functionName = `f03_reject_commit_fn_${suffix}`;
    await pool.query(`
      CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.event_id = '${purchaseEventId}'::uuid THEN
          RAISE EXCEPTION 'injected_commit_constraint_failure' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE CONSTRAINT TRIGGER ${triggerName} AFTER INSERT ON tickets
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${functionName}();
    `);
    const input = {
      eventId: purchaseEventId,
      channel: 'storefront' as const,
      participantUserId: participantId,
      buyerEmail: `commit-failure-${randomUUID()}@example.test`,
      cardNumber: '1111111111110001',
    };
    const before = await pool.query<{ tickets: number; jobs: number }>(
      `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = $1) AS tickets,
              (SELECT count(*)::int FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id
               WHERE t.event_id = $1) AS jobs`,
      [purchaseEventId],
    );

    try {
      await expect(new TicketingService(new TicketingRepository(pool)).purchaseTicket(input))
        .rejects.toThrow('injected_commit_constraint_failure');

      const afterFailure = await pool.query<{ tickets: number; jobs: number }>(
        `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = $1) AS tickets,
                (SELECT count(*)::int FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id
                 WHERE t.event_id = $1) AS jobs`,
        [purchaseEventId],
      );
      expect(afterFailure.rows).toEqual(before.rows);
    } finally {
      await pool.query(`DROP TRIGGER ${triggerName} ON tickets`);
      await pool.query(`DROP FUNCTION ${functionName}()`);
    }
    await expect(new TicketingService(new TicketingRepository(pool)).purchaseTicket(input))
      .resolves.toMatchObject({ status: 'pending' });
  });

  it('increments the occupancy-limit violation metric when stored occupancy exceeds event capacity', async () => {
    await pool.query(
      `INSERT INTO tickets (event_id, buyer_email, channel, code, status, price_paid_cents)
       VALUES ($1, 'second-buyer@example.test', 'partner', $2, 'pending', 10000)`,
      [eventId, `F03-${randomUUID()}`],
    );
    await pool.query('UPDATE events SET capacity = 1 WHERE id = $1', [eventId]);
    const metrics = new TicketingMetrics();
    const service = new TicketingService(new TicketingRepository(pool), { metrics });

    await expect(service.purchaseTicket({
      eventId,
      channel: 'partner',
      buyerEmail: 'third-buyer@example.test',
      cardNumber: '1111111111110001',
    })).rejects.toMatchObject({ code: 'sold_out' });

    expect(metrics.snapshot()).toContainEqual(expect.objectContaining({
      name: 'ticket_occupancy_limit_violation_total',
      type: 'counter',
      labels: { operation: 'purchase' },
      value: 1,
    }));
  });

  it('returns event revenue above the PostgreSQL 32-bit integer range', async () => {
    await pool.query(
      `INSERT INTO tickets (event_id, buyer_email, channel, code, status, price_paid_cents)
       VALUES ($1, 'high-value-a@example.test', 'partner', $2, 'confirmed', 1500000000),
              ($1, 'high-value-b@example.test', 'partner', $3, 'confirmed', 1500000000)`,
      [eventId, `F03-${randomUUID()}`, `F03-${randomUUID()}`],
    );

    await expect(new TicketingService(new TicketingRepository(pool)).getEventSalesSummary(eventId))
      .resolves.toMatchObject({ confirmed: 2, revenueCents: 3_000_000_000 });
  });
});
