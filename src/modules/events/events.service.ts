import type { PoolClient } from 'pg';
import type { CreateEventInput, EventActor, EventCommands, EventId, EventRecord } from './events.types.js';
import { validateCreateEventInput } from './events.schema.js';

export class EventNotFoundError extends Error {
  readonly code = 'event_not_found';

  constructor() {
    super('event_not_found');
    this.name = 'EventNotFoundError';
  }
}

export class EventNotPublishableError extends Error {
  readonly code = 'event_not_publishable';

  constructor() {
    super('event_not_publishable');
    this.name = 'EventNotPublishableError';
  }
}

export interface EventsRepositoryPort {
  createDraft(organizerId: string, input: CreateEventInput, timestamp: Date): Promise<EventRecord>;
  transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T>;
  findByIdForUpdate(client: PoolClient, eventId: EventId): Promise<EventRecord | null>;
  saveInTransaction(client: PoolClient, event: EventRecord): Promise<void>;
}

export class EventsService implements EventCommands {
  constructor(
    private readonly repository: EventsRepositoryPort,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async createDraft(actor: EventActor, input: CreateEventInput): Promise<EventRecord> {
    if (actor.role !== 'organizer' || !actor.id) throw new EventNotFoundError();
    const timestamp = this.clock();
    const normalized = validateCreateEventInput(input, timestamp);
    return this.repository.createDraft(actor.id, normalized, timestamp);
  }

  async publish(actor: EventActor, eventId: EventId): Promise<EventRecord> {
    if (actor.role !== 'organizer' || !actor.id) throw new EventNotFoundError();

    return this.repository.transaction(async (client) => {
      const event = await this.repository.findByIdForUpdate(client, eventId);
      if (!event || event.organizerId !== actor.id) throw new EventNotFoundError();
      if (event.status === 'cancelled') throw new EventNotPublishableError();
      if (event.status === 'published') return event;

      const published: EventRecord = {
        ...event,
        status: 'published',
        updatedAt: this.clock().toISOString(),
      };
      await this.repository.saveInTransaction(client, published);
      return published;
    });
  }
}
