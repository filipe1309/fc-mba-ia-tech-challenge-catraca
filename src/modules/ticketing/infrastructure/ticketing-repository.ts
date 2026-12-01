import type { Pool as PgPool, PoolClient } from 'pg';
import { performance } from 'node:perf_hooks';
import type { EventRecord } from '../../events/events.types.js';
import type { PaymentOutcome } from '../domain/payment-schedule.js';
import type { EventSalesSummary, TicketChannel, TicketRecord, TicketStatus } from '../domain/ticket.js';
import { TicketingMetrics, type TicketingMetricOperation } from './ticketing-metrics.js';

export interface LockedEvent {
  readonly id: string;
  readonly organizerId: string;
  readonly name: string;
  readonly startsAt: string;
  readonly venue: string;
  readonly capacity: number;
  readonly priceCents: number;
  readonly status: 'draft' | 'published' | 'cancelled';
}

export interface EventTerms {
  readonly name: string;
  readonly startsAt: string;
  readonly venue: string;
  readonly capacity: number;
  readonly priceCents: number;
}

export interface PaymentCandidate {
  readonly jobId: string;
  readonly ticketId: string;
  readonly eventId: string;
}

export interface LockedPaymentJob {
  readonly id: string;
  readonly ticketId: string;
  readonly state: 'pending' | 'completed' | 'cancelled';
  readonly outcome: PaymentOutcome;
  readonly dueAt: string;
}

export interface EventSalesAggregate extends EventSalesSummary {
  readonly capacity: number;
  readonly eventStatus: LockedEvent['status'];
}

export interface OwnedEventSalesSnapshot {
  readonly event: EventRecord;
  readonly summary: EventSalesSummary;
}

export interface NewTicket {
  readonly id: string;
  readonly eventId: string;
  readonly participantUserId: string | null;
  readonly buyerEmail: string;
  readonly channel: TicketChannel;
  readonly code: string;
  readonly pricePaidCents: number;
}

export interface TicketingRepositoryPort {
  isParticipant(userId: string): Promise<boolean>;
  transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T>;
  findEventForUpdate(client: PoolClient, eventId: string, operation?: TicketingMetricOperation): Promise<LockedEvent | null>;
  countOccupyingTickets(client: PoolClient, eventId: string): Promise<number>;
  updateEventTerms(client: PoolClient, eventId: string, terms: EventTerms): Promise<void>;
  insertTicket(client: PoolClient, ticket: NewTicket): Promise<TicketRecord | null>;
  insertPaymentJob(client: PoolClient, ticketId: string, outcome: PaymentOutcome, delayMs: number): Promise<void>;
  listDuePaymentJobs(limit?: number): Promise<readonly PaymentCandidate[]>;
  findTicketForUpdate(client: PoolClient, ticketId: string): Promise<TicketRecord | null>;
  findTicketByCodeForUpdate(client: PoolClient, eventId: string, code: string): Promise<TicketRecord | null>;
  findPaymentJobForUpdate(client: PoolClient, jobId: string): Promise<LockedPaymentJob | null>;
  isPaymentJobDue(client: PoolClient, jobId: string): Promise<boolean>;
  updateTicketStatus(client: PoolClient, ticketId: string, from: TicketStatus, to: TicketStatus): Promise<boolean>;
  completePaymentJob(client: PoolClient, jobId: string): Promise<boolean>;
  cancelPaymentJob(client: PoolClient, jobId: string, reason: 'event_cancelled' | 'ticket_not_pending'): Promise<boolean>;
  findTicketsForUpdate(client: PoolClient, eventId: string): Promise<readonly TicketRecord[]>;
  findPaymentJobsForTicketsForUpdate(client: PoolClient, ticketIds: readonly string[]): Promise<readonly LockedPaymentJob[]>;
  cancelEventStatus(client: PoolClient, eventId: string): Promise<void>;
  checkInTicket(client: PoolClient, ticketId: string): Promise<boolean>;
  findTicket(ticketId: string): Promise<TicketRecord | null>;
  getEventSalesAggregate(eventId: string): Promise<EventSalesAggregate | null>;
  getOwnedEventSalesSnapshot(organizerId: string, eventId: string): Promise<OwnedEventSalesSnapshot | null>;
  getPendingPaymentJobCount(): Promise<number>;
  getPaymentJobLatenessSeconds(client: PoolClient, jobId: string): Promise<number>;
}

interface TicketRow {
  id: string;
  event_id: string;
  participant_user_id: string | null;
  buyer_email: string;
  channel: TicketChannel;
  code: string;
  status: TicketStatus;
  checked_in: boolean;
  price_paid_cents: number;
  created_at: Date;
  updated_at: Date;
  checked_in_at: Date | null;
}

interface EventRow {
  id: string;
  organizer_id: string;
  name: string;
  starts_at: Date;
  venue: string;
  capacity: number;
  price_cents: number;
  status: LockedEvent['status'];
}

interface PaymentJobRow {
  id: string;
  ticket_id: string;
  state: LockedPaymentJob['state'];
  outcome: PaymentOutcome;
  due_at: Date;
}

const ticketColumns = `id, event_id, participant_user_id, buyer_email, channel, code,
  status, checked_in, price_paid_cents, created_at, updated_at, checked_in_at`;

function mapTicket(row: TicketRow): TicketRecord {
  return Object.freeze({
    id: row.id,
    eventId: row.event_id,
    participantUserId: row.participant_user_id,
    buyerEmail: row.buyer_email,
    channel: row.channel,
    code: row.code,
    status: row.status,
    checkedIn: row.checked_in,
    pricePaidCents: row.price_paid_cents,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    checkedInAt: row.checked_in_at?.toISOString() ?? null,
  });
}

export class TicketingRepository implements TicketingRepositoryPort {
  constructor(
    private readonly database: PgPool,
    private readonly metrics?: TicketingMetrics,
  ) {}

  async isParticipant(userId: string): Promise<boolean> {
    const result = await this.database.query(
      "SELECT 1 FROM users WHERE id = $1 AND role = 'participant'",
      [userId],
    );
    return result.rowCount === 1;
  }

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.database.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async findEventForUpdate(
    client: PoolClient,
    eventId: string,
    operation: TicketingMetricOperation = 'purchase',
  ): Promise<LockedEvent | null> {
    const startedAt = performance.now();
    const result = await client.query<EventRow>(
      `SELECT id, organizer_id, name, starts_at, venue, capacity, price_cents, status
       FROM events WHERE id = $1 FOR UPDATE`,
      [eventId],
    );
    this.metrics?.observe('event_lock_wait_seconds', (performance.now() - startedAt) / 1_000, { operation });
    const row = result.rows[0];
    if (!row) return null;
    return Object.freeze({
      id: row.id,
      organizerId: row.organizer_id,
      name: row.name,
      startsAt: row.starts_at.toISOString(),
      venue: row.venue,
      capacity: row.capacity,
      priceCents: row.price_cents,
      status: row.status,
    });
  }

  async countOccupyingTickets(client: PoolClient, eventId: string): Promise<number> {
    const result = await client.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM tickets WHERE event_id = $1 AND status IN ('pending', 'confirmed')",
      [eventId],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async updateEventTerms(client: PoolClient, eventId: string, terms: EventTerms): Promise<void> {
    const result = await client.query(
      `UPDATE events
       SET name = $2, starts_at = $3, venue = $4, capacity = $5, price_cents = $6, updated_at = clock_timestamp()
       WHERE id = $1`,
      [eventId, terms.name, terms.startsAt, terms.venue, terms.capacity, terms.priceCents],
    );
    if (result.rowCount !== 1) throw new Error('transactional_event_write_failed');
  }

  async insertTicket(client: PoolClient, ticket: NewTicket): Promise<TicketRecord | null> {
    const result = await client.query<TicketRow>(
      `INSERT INTO tickets
         (id, event_id, participant_user_id, buyer_email, channel, code, status, checked_in, price_paid_cents)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending', false, $7)
       ON CONFLICT (code) DO NOTHING
       RETURNING ${ticketColumns}`,
      [
        ticket.id,
        ticket.eventId,
        ticket.participantUserId,
        ticket.buyerEmail,
        ticket.channel,
        ticket.code,
        ticket.pricePaidCents,
      ],
    );
    return result.rows[0] ? mapTicket(result.rows[0]) : null;
  }

  async insertPaymentJob(
    client: PoolClient,
    ticketId: string,
    outcome: PaymentOutcome,
    delayMs: number,
  ): Promise<void> {
    await client.query(
      `INSERT INTO payment_jobs (ticket_id, state, outcome, due_at)
       VALUES ($1, 'pending', $2, clock_timestamp() + ($3 * interval '1 millisecond'))`,
      [ticketId, outcome, delayMs],
    );
  }

  async listDuePaymentJobs(limit = 100): Promise<readonly PaymentCandidate[]> {
    const safeLimit = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 1_000) : 100;
    const result = await this.database.query<{ job_id: string; ticket_id: string; event_id: string }>(
      `SELECT j.id AS job_id, j.ticket_id, t.event_id
       FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id
       WHERE j.state = 'pending' AND j.due_at <= clock_timestamp()
       ORDER BY j.due_at ASC, j.id ASC
       LIMIT $1`,
      [safeLimit],
    );
    return result.rows.map((row) => Object.freeze({ jobId: row.job_id, ticketId: row.ticket_id, eventId: row.event_id }));
  }

  async findTicketForUpdate(client: PoolClient, ticketId: string): Promise<TicketRecord | null> {
    const result = await client.query<TicketRow>(
      `SELECT ${ticketColumns} FROM tickets WHERE id = $1 FOR UPDATE`,
      [ticketId],
    );
    return result.rows[0] ? mapTicket(result.rows[0]) : null;
  }

  async findTicketByCodeForUpdate(
    client: PoolClient,
    eventId: string,
    code: string,
  ): Promise<TicketRecord | null> {
    const result = await client.query<TicketRow>(
      `SELECT ${ticketColumns} FROM tickets WHERE event_id = $1 AND code = $2 FOR UPDATE`,
      [eventId, code],
    );
    return result.rows[0] ? mapTicket(result.rows[0]) : null;
  }

  async findPaymentJobForUpdate(client: PoolClient, jobId: string): Promise<LockedPaymentJob | null> {
    const result = await client.query<PaymentJobRow>(
      `SELECT id, ticket_id, state, outcome, due_at FROM payment_jobs WHERE id = $1 FOR UPDATE`,
      [jobId],
    );
    const row = result.rows[0];
    return row
      ? Object.freeze({ id: row.id, ticketId: row.ticket_id, state: row.state, outcome: row.outcome, dueAt: row.due_at.toISOString() })
      : null;
  }

  async isPaymentJobDue(client: PoolClient, jobId: string): Promise<boolean> {
    const result = await client.query<{ due: boolean }>(
      'SELECT due_at <= clock_timestamp() AS due FROM payment_jobs WHERE id = $1',
      [jobId],
    );
    return result.rows[0]?.due === true;
  }

  async updateTicketStatus(
    client: PoolClient,
    ticketId: string,
    from: TicketStatus,
    to: TicketStatus,
  ): Promise<boolean> {
    const result = await client.query(
      `UPDATE tickets SET status = $3, updated_at = clock_timestamp()
       WHERE id = $1 AND status = $2`,
      [ticketId, from, to],
    );
    return result.rowCount === 1;
  }

  async completePaymentJob(client: PoolClient, jobId: string): Promise<boolean> {
    const result = await client.query(
      `UPDATE payment_jobs SET state = 'completed', completed_at = clock_timestamp()
       WHERE id = $1 AND state = 'pending'`,
      [jobId],
    );
    return result.rowCount === 1;
  }

  async cancelPaymentJob(
    client: PoolClient,
    jobId: string,
    reason: 'event_cancelled' | 'ticket_not_pending',
  ): Promise<boolean> {
    const result = await client.query(
      `UPDATE payment_jobs
       SET state = 'cancelled', cancelled_at = clock_timestamp(), terminal_reason = $2
       WHERE id = $1 AND state = 'pending'`,
      [jobId, reason],
    );
    return result.rowCount === 1;
  }

  async findTicketsForUpdate(client: PoolClient, eventId: string): Promise<readonly TicketRecord[]> {
    const result = await client.query<TicketRow>(
      `SELECT ${ticketColumns} FROM tickets WHERE event_id = $1 ORDER BY id ASC FOR UPDATE`,
      [eventId],
    );
    return result.rows.map(mapTicket);
  }

  async findPaymentJobsForTicketsForUpdate(
    client: PoolClient,
    ticketIds: readonly string[],
  ): Promise<readonly LockedPaymentJob[]> {
    const result = await client.query<PaymentJobRow>(
      `SELECT id, ticket_id, state, outcome, due_at
       FROM payment_jobs WHERE ticket_id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`,
      [ticketIds],
    );
    return result.rows.map((row) => Object.freeze({
      id: row.id,
      ticketId: row.ticket_id,
      state: row.state,
      outcome: row.outcome,
      dueAt: row.due_at.toISOString(),
    }));
  }

  async cancelEventStatus(client: PoolClient, eventId: string): Promise<void> {
    const result = await client.query(
      `UPDATE events SET status = 'cancelled', updated_at = clock_timestamp()
       WHERE id = $1 AND status = 'published'`,
      [eventId],
    );
    if (result.rowCount !== 1) throw new Error('transactional_event_write_failed');
  }

  async checkInTicket(client: PoolClient, ticketId: string): Promise<boolean> {
    const result = await client.query(
      `UPDATE tickets SET checked_in = true, checked_in_at = clock_timestamp(), updated_at = clock_timestamp()
       WHERE id = $1 AND status = 'confirmed' AND checked_in = false`,
      [ticketId],
    );
    return result.rowCount === 1;
  }

  async findTicket(ticketId: string): Promise<TicketRecord | null> {
    const result = await this.database.query<TicketRow>(
      `SELECT ${ticketColumns} FROM tickets WHERE id = $1`,
      [ticketId],
    );
    return result.rows[0] ? mapTicket(result.rows[0]) : null;
  }

  async getEventSalesAggregate(eventId: string): Promise<EventSalesAggregate | null> {
    const result = await this.database.query<{
      event_status: LockedEvent['status'];
      capacity: number;
      confirmed: number;
      pending: number;
      check_ins: number;
      revenue_cents: string;
      refunded: number;
    }>(
      `SELECT e.status AS event_status, e.capacity,
              count(t.id) FILTER (WHERE t.status = 'confirmed')::int AS confirmed,
              count(t.id) FILTER (WHERE t.status = 'pending')::int AS pending,
              count(t.id) FILTER (WHERE t.status = 'confirmed' AND t.checked_in)::int AS check_ins,
              coalesce(sum(t.price_paid_cents) FILTER (WHERE t.status = 'confirmed'), 0)::text AS revenue_cents,
              count(t.id) FILTER (WHERE t.status = 'refunded')::int AS refunded
       FROM events e LEFT JOIN tickets t ON t.event_id = e.id
       WHERE e.id = $1
       GROUP BY e.id`,
      [eventId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const occupied = row.pending + row.confirmed;
    const revenueCents = Number(row.revenue_cents);
    if (!Number.isSafeInteger(revenueCents) || revenueCents < 0) {
      throw new Error('event_revenue_out_of_range');
    }
    return Object.freeze({
      capacity: row.capacity,
      eventStatus: row.event_status,
      confirmed: row.confirmed,
      pending: row.pending,
      checkIns: row.event_status === 'cancelled' ? 0 : row.check_ins,
      availableSeats: row.event_status === 'cancelled' ? 0 : Math.max(row.capacity - occupied, 0),
      revenueCents,
      refunded: row.refunded,
    });
  }

  async getOwnedEventSalesSnapshot(organizerId: string, eventId: string): Promise<OwnedEventSalesSnapshot | null> {
    const result = await this.database.query<{
      id: string;
      organizer_id: string;
      name: string;
      starts_at: Date;
      venue: string;
      capacity: number;
      price_cents: number;
      event_status: LockedEvent['status'];
      created_at: Date;
      updated_at: Date;
      confirmed: number;
      pending: number;
      available_seats: number;
      check_ins: number;
      revenue_cents: string;
      refunded: number;
    }>(
      `SELECT e.id, e.organizer_id, e.name, e.starts_at, e.venue, e.capacity,
              e.price_cents, e.status AS event_status, e.created_at, e.updated_at,
              count(t.id) FILTER (WHERE t.status = 'confirmed')::int AS confirmed,
              count(t.id) FILTER (WHERE t.status = 'pending')::int AS pending,
              CASE WHEN e.status = 'cancelled' THEN 0
                   ELSE count(t.id) FILTER (WHERE t.status = 'confirmed' AND t.checked_in)::int
              END AS check_ins,
              CASE WHEN e.status = 'cancelled' THEN 0
                   ELSE greatest(
                     e.capacity - count(t.id) FILTER (WHERE t.status IN ('pending', 'confirmed')),
                     0
                   )::int
              END AS available_seats,
              coalesce(sum(t.price_paid_cents) FILTER (WHERE t.status = 'confirmed'), 0)::text AS revenue_cents,
              count(t.id) FILTER (WHERE t.status = 'refunded')::int AS refunded
       FROM events e LEFT JOIN tickets t ON t.event_id = e.id
       WHERE e.organizer_id = $1 AND e.id = $2
       GROUP BY e.id`,
      [organizerId, eventId],
    );
    const row = result.rows[0];
    if (!row) return null;

    const revenueCents = Number(row.revenue_cents);
    if (!Number.isSafeInteger(revenueCents) || revenueCents < 0) {
      throw new Error('event_revenue_out_of_range');
    }
    const event: EventRecord = Object.freeze({
      id: row.id,
      organizerId: row.organizer_id,
      name: row.name,
      startsAt: row.starts_at.toISOString(),
      venue: row.venue,
      capacity: row.capacity,
      priceCents: row.price_cents,
      status: row.event_status,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    });
    const summary: EventSalesSummary = Object.freeze({
      confirmed: row.confirmed,
      pending: row.pending,
      checkIns: row.check_ins,
      availableSeats: row.available_seats,
      revenueCents,
      refunded: row.refunded,
    });
    return Object.freeze({ event, summary });
  }

  async getPendingPaymentJobCount(): Promise<number> {
    const result = await this.database.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM payment_jobs WHERE state = 'pending'",
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async getPaymentJobLatenessSeconds(client: PoolClient, jobId: string): Promise<number> {
    const result = await client.query<{ lateness: string }>(
      `SELECT greatest(0, extract(epoch FROM clock_timestamp() - due_at))::text AS lateness
       FROM payment_jobs WHERE id = $1`,
      [jobId],
    );
    return Number(result.rows[0]?.lateness ?? 0);
  }
}
