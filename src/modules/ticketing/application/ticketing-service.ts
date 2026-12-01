import { randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { schedulePayment } from '../domain/payment-schedule.js';
import { validateCreateEventInput } from '../../events/events.schema.js';
import type { EventRecord } from '../../events/events.types.js';
import {
  TicketingDomainError,
  type EventSalesSummary,
  type PurchaseResult,
  type PurchaseTicketInput,
  type TicketRecord,
} from '../domain/ticket.js';
import type { EventTerms, OwnedEventSalesSnapshot, TicketingRepositoryPort } from '../infrastructure/ticketing-repository.js';
import type { TicketingMetrics } from '../infrastructure/ticketing-metrics.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_CODE_ATTEMPTS = 3;

export interface TicketingServiceOptions {
  readonly clock?: () => Date;
  readonly schedulePayment?: typeof schedulePayment;
  readonly metrics?: TicketingMetrics;
  readonly generateTicketCode?: () => string;
}

export interface EditEventInput {
  readonly eventId: string;
  readonly organizerId: string;
  readonly startsAt: string;
  readonly capacity: number;
  readonly priceCents: number;
  readonly name?: string;
  readonly venue?: string;
}

export interface CancelEventResult {
  readonly eventId: string;
  readonly status: 'cancelled';
  readonly ticketsCancelled: number;
  readonly ticketsRefunded: number;
  readonly jobsCancelled: number;
}

export type CheckInResult =
  | { readonly result: 'Ingresso inválido para este evento' }
  | { readonly result: 'Evento cancelado' }
  | { readonly result: 'Ingresso não confirmado' }
  | { readonly result: 'Ingresso já utilizado' }
  | { readonly result: 'Entrada liberada'; readonly ticket: TicketRecord };

export class TicketingService {
  private readonly clock: () => Date;
  private readonly paymentScheduler: typeof schedulePayment;
  private readonly metrics?: TicketingMetrics;
  private readonly generateTicketCode: () => string;

  constructor(
    private readonly repository: TicketingRepositoryPort,
    options: TicketingServiceOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date());
    this.paymentScheduler = options.schedulePayment ?? schedulePayment;
    this.metrics = options.metrics;
    this.generateTicketCode = options.generateTicketCode ?? (() => randomBytes(16).toString('hex').toUpperCase());
  }

  async purchaseTicket(input: PurchaseTicketInput): Promise<PurchaseResult> {
    const startedAt = performance.now();
    const channel = input?.channel === 'storefront' ? 'storefront' : 'partner';
    try {
      const result = await this.purchaseTicketCore(input);
      this.metrics?.increment('ticket_purchase_total', { channel, outcome: 'accepted' });
      this.metrics?.observe('ticket_purchase_duration_seconds', (performance.now() - startedAt) / 1_000, { operation: 'purchase' });
      void this.refreshPendingJobGauge();
      return result;
    } catch (error) {
      const outcome = error instanceof TicketingDomainError
        ? error.code === 'invalid_purchase'
          ? 'invalid'
          : error.code === 'event_not_available'
            ? 'event_unavailable'
            : error.code === 'sold_out'
              ? 'sold_out'
              : 'failed'
        : 'failed';
      this.metrics?.increment('ticket_purchase_total', { channel, outcome });
      this.metrics?.observe('ticket_purchase_duration_seconds', (performance.now() - startedAt) / 1_000, { operation: 'purchase' });
      throw error;
    }
  }

  private async purchaseTicketCore(input: PurchaseTicketInput): Promise<PurchaseResult> {
    if (!input || typeof input !== 'object' || typeof input.eventId !== 'string' || !UUID_PATTERN.test(input.eventId)) {
      throw new TicketingDomainError('invalid_purchase');
    }
    if (input.channel !== 'storefront' && input.channel !== 'partner') {
      throw new TicketingDomainError('invalid_purchase');
    }

    if (typeof input.buyerEmail !== 'string') throw new TicketingDomainError('invalid_purchase');
    const buyerEmail = input.buyerEmail.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(buyerEmail)) throw new TicketingDomainError('invalid_purchase');

    let participantUserId: string | null = null;
    if (input.channel === 'storefront') {
      if (!input.participantUserId || !UUID_PATTERN.test(input.participantUserId)) {
        throw new TicketingDomainError('invalid_purchase');
      }
      if (!(await this.repository.isParticipant(input.participantUserId))) {
        throw new TicketingDomainError('invalid_purchase');
      }
      participantUserId = input.participantUserId;
    } else if (input.participantUserId !== undefined) {
      throw new TicketingDomainError('invalid_purchase');
    }

    const schedule = this.paymentScheduler(input.cardNumber);

    return this.repository.transaction(async (client) => {
      const event = await this.repository.findEventForUpdate(client, input.eventId, 'purchase');
      if (!event || event.status !== 'published') throw new TicketingDomainError('event_not_available');

      // This occupancy query is intentionally separate and runs only after the event row lock.
      const occupied = await this.repository.countOccupyingTickets(client, event.id);
      this.recordOccupancyLimitViolation(occupied, event.capacity, 'purchase');
      if (occupied >= event.capacity) throw new TicketingDomainError('sold_out');

      for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
        const ticket = await this.repository.insertTicket(client, {
          id: randomUUID(),
          eventId: event.id,
          participantUserId,
          buyerEmail,
          channel: input.channel,
          code: this.generateTicketCode(),
          pricePaidCents: event.priceCents,
        });
        if (!ticket) continue;

        await this.repository.insertPaymentJob(client, ticket.id, schedule.outcome, schedule.delayMs);
        return Object.freeze({
          ticketId: ticket.id,
          code: ticket.code,
          eventId: ticket.eventId,
          status: 'pending',
          pricePaidCents: ticket.pricePaidCents,
        });
      }

      throw new TicketingDomainError('ticket_code_collision');
    });
  }

  async editEvent(input: EditEventInput): Promise<EventTerms & { readonly id: string; readonly organizerId: string; readonly status: 'draft' | 'published' | 'cancelled' }> {
    if (
      !input ||
      !UUID_PATTERN.test(input.eventId) ||
      !UUID_PATTERN.test(input.organizerId) ||
      !Number.isSafeInteger(input.capacity) ||
      input.capacity < 1 ||
      input.capacity > 2_147_483_647 ||
      !Number.isSafeInteger(input.priceCents) ||
      input.priceCents < 1 ||
      input.priceCents > 2_147_483_647
    ) {
      throw new TicketingDomainError('event_not_editable');
    }

    let validatedTerms: EventTerms;
    try {
      validatedTerms = validateCreateEventInput({
        name: input.name ?? 'Existing event',
        startsAt: input.startsAt,
        venue: input.venue ?? 'Existing venue',
        capacity: input.capacity,
        priceCents: input.priceCents,
      }, this.clock());
    } catch {
      throw new TicketingDomainError('event_not_editable');
    }

    return this.repository.transaction(async (client) => {
      const event = await this.repository.findEventForUpdate(client, input.eventId, 'edit');
      if (!event || event.organizerId !== input.organizerId || event.status === 'cancelled') {
        throw new TicketingDomainError('event_not_editable');
      }

      const occupied = await this.repository.countOccupyingTickets(client, event.id);
      this.recordOccupancyLimitViolation(occupied, event.capacity, 'edit');
      if (input.capacity < occupied) throw new TicketingDomainError('capacity_below_occupancy');

      const terms: EventTerms = {
        name: input.name === undefined ? event.name : validatedTerms.name,
        startsAt: validatedTerms.startsAt,
        venue: input.venue === undefined ? event.venue : validatedTerms.venue,
        capacity: validatedTerms.capacity,
        priceCents: validatedTerms.priceCents,
      };
      await this.repository.updateEventTerms(client, event.id, terms);
      return Object.freeze({
        ...terms,
        id: event.id,
        organizerId: event.organizerId,
        status: event.status,
      });
    });
  }

  async cancelEvent(input: { readonly eventId: string; readonly organizerId: string }): Promise<CancelEventResult> {
    if (!UUID_PATTERN.test(input.eventId) || !UUID_PATTERN.test(input.organizerId)) {
      throw new TicketingDomainError('event_not_editable');
    }

    const startedAt = performance.now();
    const committedTransitions: Array<{
      readonly from: 'pending' | 'confirmed';
      readonly to: 'cancelled' | 'refunded';
    }> = [];
    try {
      const result = await this.repository.transaction(async (client) => {
      const event = await this.repository.findEventForUpdate(client, input.eventId, 'cancel');
      if (!event || event.organizerId !== input.organizerId) throw new TicketingDomainError('event_not_editable');
      if (event.status === 'cancelled') {
        return Object.freeze({ eventId: event.id, status: 'cancelled', ticketsCancelled: 0, ticketsRefunded: 0, jobsCancelled: 0 });
      }
      if (event.status !== 'published') throw new TicketingDomainError('event_not_editable');

      const tickets = await this.repository.findTicketsForUpdate(client, event.id);
      const pendingTickets = tickets.filter((ticket) => ticket.status === 'pending');
      const pendingIds = pendingTickets.map((ticket) => ticket.id);
      const jobs = await this.repository.findPaymentJobsForTicketsForUpdate(client, pendingIds);

      await this.repository.cancelEventStatus(client, event.id);
      let ticketsCancelled = 0;
      let ticketsRefunded = 0;
      for (const ticket of tickets) {
        if (ticket.status === 'pending') {
          if (!(await this.repository.updateTicketStatus(client, ticket.id, 'pending', 'cancelled'))) {
            throw new Error('ticket_cancel_transition_failed');
          }
          ticketsCancelled += 1;
          committedTransitions.push({ from: 'pending', to: 'cancelled' });
        } else if (ticket.status === 'confirmed') {
          if (!(await this.repository.updateTicketStatus(client, ticket.id, 'confirmed', 'refunded'))) {
            throw new Error('ticket_refund_transition_failed');
          }
          ticketsRefunded += 1;
          committedTransitions.push({ from: 'confirmed', to: 'refunded' });
        }
      }

      let jobsCancelled = 0;
      for (const job of jobs) {
        if (job.state === 'pending') {
          if (await this.repository.cancelPaymentJob(client, job.id, 'event_cancelled')) jobsCancelled += 1;
        }
      }
      return Object.freeze({ eventId: event.id, status: 'cancelled', ticketsCancelled, ticketsRefunded, jobsCancelled });
      });
      for (const transition of committedTransitions) {
        this.metrics?.increment('ticket_state_transition_total', { ...transition, reason: 'event_cancelled' });
      }
      this.metrics?.observe('event_cancel_duration_seconds', (performance.now() - startedAt) / 1_000, { operation: 'cancel' });
      void this.refreshPendingJobGauge();
      return result;
    } catch (error) {
      this.metrics?.observe('event_cancel_duration_seconds', (performance.now() - startedAt) / 1_000, { operation: 'cancel' });
      throw error;
    }
  }

  async checkInTicket(input: { readonly eventId: string; readonly code: string }): Promise<CheckInResult> {
    if (!UUID_PATTERN.test(input.eventId) || typeof input.code !== 'string' || input.code.length === 0) {
      return { result: 'Ingresso inválido para este evento' };
    }

    return this.repository.transaction(async (client) => {
      const event = await this.repository.findEventForUpdate(client, input.eventId, 'check_in');
      if (!event) return { result: 'Ingresso inválido para este evento' };

      const ticket = await this.repository.findTicketByCodeForUpdate(client, event.id, input.code);
      if (!ticket) return { result: 'Ingresso inválido para este evento' };
      if (event.status === 'cancelled') return { result: 'Evento cancelado' };
      if (ticket.status !== 'confirmed') return { result: 'Ingresso não confirmado' };
      if (ticket.checkedIn) return { result: 'Ingresso já utilizado' };
      if (!(await this.repository.checkInTicket(client, ticket.id))) return { result: 'Ingresso já utilizado' };
      return {
        result: 'Entrada liberada',
        ticket: Object.freeze({ ...ticket, checkedIn: true, checkedInAt: this.clock().toISOString() }),
      };
    });
  }

  async getTicket(ticketId: string): Promise<TicketRecord> {
    if (!UUID_PATTERN.test(ticketId)) throw new TicketingDomainError('ticket_not_found');
    const ticket = await this.repository.findTicket(ticketId);
    if (!ticket) throw new TicketingDomainError('ticket_not_found');
    return ticket;
  }

  async getEventSalesSummary(eventId: string): Promise<EventSalesSummary> {
    if (!UUID_PATTERN.test(eventId)) throw new TicketingDomainError('event_not_available');
    const aggregate = await this.repository.getEventSalesAggregate(eventId);
    if (!aggregate) throw new TicketingDomainError('event_not_available');
    return Object.freeze({
      confirmed: aggregate.confirmed,
      pending: aggregate.pending,
      checkIns: aggregate.eventStatus === 'cancelled' ? 0 : aggregate.checkIns,
      availableSeats: aggregate.eventStatus === 'cancelled' ? 0 : aggregate.availableSeats,
      revenueCents: aggregate.revenueCents,
      refunded: aggregate.refunded,
    });
  }

  async getOwnedEventSalesSnapshot(
    organizerId: string,
    eventId: string,
  ): Promise<{ readonly event: EventRecord; readonly summary: EventSalesSummary } | null> {
    if (!UUID_PATTERN.test(organizerId) || !UUID_PATTERN.test(eventId)) return null;
    const snapshot: OwnedEventSalesSnapshot | null = await this.repository.getOwnedEventSalesSnapshot(organizerId, eventId);
    return snapshot;
  }

  private async refreshPendingJobGauge(): Promise<void> {
    if (!this.metrics) return;
    try {
      this.metrics.setGauge('payment_job_pending', await this.repository.getPendingPaymentJobCount());
    } catch {
      return;
    }
  }

  private recordOccupancyLimitViolation(occupied: number, capacity: number, operation: 'purchase' | 'edit'): void {
    if (occupied > capacity) {
      this.metrics?.increment('ticket_occupancy_limit_violation_total', { operation });
    }
  }
}
