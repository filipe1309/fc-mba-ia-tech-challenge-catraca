import { EventsRepository } from '../events/events.repository.js';
import type { EventRecord, PublicEvent } from '../events/events.types.js';
import { TicketingService } from '../ticketing/application/ticketing-service.js';
import { TicketingDomainError, type PurchaseResult, type TicketRecord } from '../ticketing/domain/ticket.js';
import type { Pool as PgPool } from 'pg';
import { TicketingRepository } from '../ticketing/infrastructure/ticketing-repository.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface PartnerEventListing {
  readonly id: string;
  readonly name: string;
  readonly startsAt: string;
  readonly priceCents: number;
  readonly availableSeats: number;
}

export class PartnerService {
  readonly events: EventsRepository;
  readonly ticketing: TicketingService;

  constructor(database: PgPool) {
    this.events = new EventsRepository(database);
    this.ticketing = new TicketingService(new TicketingRepository(database));
  }

  async listEvents(): Promise<readonly PartnerEventListing[]> {
    const events: readonly PublicEvent[] = await this.events.listPublished();
    const listings = await Promise.all(events.map(async (event) => {
      const summary = await this.ticketing.getEventSalesSummary(event.id);
      if (summary.availableSeats === 0 && summary.pending === 0 && summary.confirmed === 0) {
        const current = await this.events.findById(event.id);
        if (!current || current.status !== 'published') return null;
      }
      return Object.freeze({
        id: event.id,
        name: event.name,
        startsAt: event.startsAt,
        priceCents: event.priceCents,
        availableSeats: Math.max(summary.availableSeats, 0),
      });
    }));
    return listings.filter((event): event is PartnerEventListing => event !== null);
  }

  async findPurchasableEvent(eventId: string): Promise<EventRecord | null> {
    if (!UUID_PATTERN.test(eventId)) return null;
    const event = await this.events.findById(eventId);
    return event?.status === 'published' ? event : null;
  }

  async purchase(input: {
    readonly eventId: string;
    readonly buyerEmail: string;
    readonly cardNumber: string;
  }): Promise<PurchaseResult> {
    return this.ticketing.purchaseTicket({ ...input, channel: 'partner' });
  }

  async findTicket(ticketId: string): Promise<TicketRecord | null> {
    if (!UUID_PATTERN.test(ticketId)) return null;
    try {
      return await this.ticketing.getTicket(ticketId);
    } catch (error) {
      if (error instanceof TicketingDomainError && error.code === 'ticket_not_found') return null;
      throw error;
    }
  }
}
