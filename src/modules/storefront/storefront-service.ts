import type { Pool as PgPool } from 'pg';
import { EventsRepository } from '../events/events.repository.js';
import type { PublicEvent } from '../events/events.types.js';
import type { TicketRecord, TicketStatus } from '../ticketing/domain/ticket.js';
import type { TicketingRepository } from '../ticketing/infrastructure/ticketing-repository.js';

export const ticketStatusLabels: Readonly<Record<TicketStatus, string>> = Object.freeze({
  pending: 'pendente',
  confirmed: 'confirmado',
  declined: 'recusado',
  cancelled: 'cancelado',
  refunded: 'estornado',
});

export interface StorefrontEvent extends PublicEvent {
  readonly availableSeats: number;
}

export interface ParticipantTicket {
  readonly ticketId: string;
  readonly eventName: string;
  readonly eventStartsAt: string;
  readonly status: TicketStatus;
  readonly label: string;
  readonly code: string;
  readonly createdAt: string;
}

export class StorefrontService {
  private readonly events: EventsRepository;

  constructor(
    private readonly database: PgPool,
    private readonly ticketingRepository: TicketingRepository,
  ) {
    this.events = new EventsRepository(database);
  }

  async listEvents(): Promise<readonly StorefrontEvent[]> {
    const publishedEvents = await this.events.listPublished();
    const availableEvents: StorefrontEvent[] = [];
    for (const event of publishedEvents) {
      const sales = await this.ticketingRepository.getEventSalesAggregate(event.id);
      if (!sales || sales.eventStatus !== 'published') continue;
      availableEvents.push(Object.freeze({ ...event, availableSeats: sales.availableSeats }));
    }
    return availableEvents;
  }

  async findPublicEvent(eventId: string): Promise<StorefrontEvent | null> {
    const event = await this.events.findPublicById(eventId);
    if (!event) return null;
    const sales = await this.ticketingRepository.getEventSalesAggregate(eventId);
    if (!sales || sales.eventStatus !== 'published') return null;
    return Object.freeze({ ...event, availableSeats: sales.availableSeats });
  }

  async listParticipantTickets(participantUserId: string): Promise<readonly ParticipantTicket[]> {
    const result = await this.database.query<{
      ticket_id: string;
      event_name: string;
      event_starts_at: Date;
      status: TicketRecord['status'];
      code: string;
      created_at: Date;
    }>(
      `SELECT t.id AS ticket_id, e.name AS event_name, e.starts_at AS event_starts_at,
              t.status, t.code, t.created_at
       FROM tickets t
       JOIN events e ON e.id = t.event_id
       WHERE t.participant_user_id = $1 AND t.channel = 'storefront'
       ORDER BY t.created_at DESC, t.id ASC`,
      [participantUserId],
    );
    return result.rows.map((row) => Object.freeze({
      ticketId: row.ticket_id,
      eventName: row.event_name,
      eventStartsAt: row.event_starts_at.toISOString(),
      status: row.status,
      label: ticketStatusLabels[row.status],
      code: row.code,
      createdAt: row.created_at.toISOString(),
    }));
  }

  async findParticipantTicket(participantUserId: string, ticketId: string): Promise<ParticipantTicket | null> {
    const result = await this.database.query<{
      ticket_id: string;
      event_name: string;
      event_starts_at: Date;
      status: TicketRecord['status'];
      code: string;
      created_at: Date;
    }>(
      `SELECT t.id AS ticket_id, e.name AS event_name, e.starts_at AS event_starts_at,
              t.status, t.code, t.created_at
       FROM tickets t
       JOIN events e ON e.id = t.event_id
       WHERE t.participant_user_id = $1 AND t.channel = 'storefront' AND t.id = $2`,
      [participantUserId, ticketId],
    );
    const row = result.rows[0];
    return row
      ? Object.freeze({
          ticketId: row.ticket_id,
          eventName: row.event_name,
          eventStartsAt: row.event_starts_at.toISOString(),
          status: row.status,
          label: ticketStatusLabels[row.status],
          code: row.code,
          createdAt: row.created_at.toISOString(),
        })
      : null;
  }
}