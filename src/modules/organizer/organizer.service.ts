import type { CreateEventInput, EventRecord } from '../events/events.types.js';
import type { EventsRepository } from '../events/events.repository.js';
import { EventNotFoundError, type EventsService } from '../events/events.service.js';
import type { EventSalesSummary } from '../ticketing/domain/ticket.js';
import type { CheckInResult, EditEventInput, TicketingService } from '../ticketing/application/ticketing-service.js';

export interface OrganizerDashboard {
  readonly event: EventRecord;
  readonly summary: EventSalesSummary;
}

export class OrganizerService {
  constructor(
    private readonly eventsRepository: EventsRepository,
    private readonly eventsService: EventsService,
    private readonly ticketingService: TicketingService,
  ) {}

  listEvents(organizerId: string): Promise<readonly EventRecord[]> {
    return this.eventsRepository.listOwnedBy(organizerId);
  }

  findOwnedEvent(organizerId: string, eventId: string): Promise<EventRecord | null> {
    return this.eventsRepository.findOwnedBy(organizerId, eventId);
  }

  async getDashboard(organizerId: string, eventId: string): Promise<OrganizerDashboard | null> {
    const event = await this.findOwnedEvent(organizerId, eventId);
    if (!event) return null;
    const summary = await this.ticketingService.getEventSalesSummary(event.id);
    return Object.freeze({ event, summary });
  }

  async editEvent(organizerId: string, eventId: string, input: CreateEventInput): Promise<boolean> {
    const event = await this.findOwnedEvent(organizerId, eventId);
    if (!event) return false;
    const edit: EditEventInput = {
      eventId: event.id,
      organizerId,
      name: input.name,
      startsAt: input.startsAt,
      venue: input.venue,
      capacity: input.capacity,
      priceCents: input.priceCents,
    };
    await this.ticketingService.editEvent(edit);
    return true;
  }

  async publishEvent(organizerId: string, eventId: string): Promise<EventRecord> {
    if (!(await this.findOwnedEvent(organizerId, eventId))) throw new EventNotFoundError();
    return this.eventsService.publish({ id: organizerId, role: 'organizer' }, eventId);
  }

  async cancelEvent(organizerId: string, eventId: string): Promise<boolean> {
    const event = await this.findOwnedEvent(organizerId, eventId);
    if (!event) return false;
    await this.ticketingService.cancelEvent({ eventId: event.id, organizerId });
    return true;
  }

  async checkIn(organizerId: string, eventId: string, code: string): Promise<{
    readonly event: EventRecord;
    readonly result: CheckInResult;
  } | null> {
    const event = await this.findOwnedEvent(organizerId, eventId);
    if (!event) return null;
    const result = await this.ticketingService.checkInTicket({ eventId: event.id, code });
    return Object.freeze({ event, result });
  }
}
