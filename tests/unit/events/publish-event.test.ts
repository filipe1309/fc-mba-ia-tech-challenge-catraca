import { describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import type { EventRecord, CreateEventInput } from '../../../src/modules/events/events.types.js';
import {
  EventNotFoundError,
  EventNotPublishableError,
  EventsService,
} from '../../../src/modules/events/events.service.js';
import type { EventsRepositoryPort } from '../../../src/modules/events/events.service.js';

const now = new Date('2026-01-01T00:00:00.000Z');
const actorA = { id: '00000000-0000-4000-8000-000000000001', role: 'organizer' as const };
const actorB = { id: '00000000-0000-4000-8000-000000000002', role: 'organizer' as const };
const input: CreateEventInput = {
  name: 'Conference',
  startsAt: '2027-01-01T10:00:00.000Z',
  venue: 'Main Hall',
  capacity: 2,
  priceCents: 1050,
};

class InMemoryEventsRepository implements EventsRepositoryPort {
  readonly records = new Map<string, EventRecord>();
  readonly saves: EventRecord[] = [];
  nextId = '00000000-0000-4000-8000-000000000099';

  async createDraft(organizerId: string, value: CreateEventInput, timestamp: Date): Promise<EventRecord> {
    const record: EventRecord = {
      id: this.nextId,
      organizerId,
      ...value,
      status: 'draft',
      createdAt: timestamp.toISOString(),
      updatedAt: timestamp.toISOString(),
    };
    this.records.set(record.id, record);
    return record;
  }

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return work({} as PoolClient);
  }

  async findByIdForUpdate(_client: PoolClient, eventId: string): Promise<EventRecord | null> {
    return this.records.get(eventId) ?? null;
  }

  async saveInTransaction(_client: PoolClient, event: EventRecord): Promise<void> {
    this.records.set(event.id, event);
    this.saves.push(event);
  }
}

describe('event commands', () => {
  it('creates a draft owned by the authenticated actor and uses server audit timestamps', async () => {
    const repository = new InMemoryEventsRepository();
    const service = new EventsService(repository, () => now);
    const forgedInput = { ...input, organizerId: actorB.id } as CreateEventInput;

    const event = await service.createDraft(actorA, forgedInput);

    expect(event).toMatchObject({
      organizerId: actorA.id,
      status: 'draft',
      priceCents: 1050,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
    expect(repository.records.size).toBe(1);
  });

  it('publishes the same draft event and makes repeated publication idempotent', async () => {
    const repository = new InMemoryEventsRepository();
    const service = new EventsService(repository, () => now);
    const created = await service.createDraft(actorA, input);

    const published = await service.publish(actorA, created.id);
    const repeated = await service.publish(actorA, created.id);

    expect(published).toMatchObject({ id: created.id, status: 'published' });
    expect(repeated).toEqual(published);
    expect(repository.saves).toHaveLength(1);
  });

  it('does not disclose missing or other organizers’ events', async () => {
    const repository = new InMemoryEventsRepository();
    const service = new EventsService(repository, () => now);
    const created = await service.createDraft(actorA, input);

    await expect(service.publish(actorB, created.id)).rejects.toBeInstanceOf(EventNotFoundError);
    await expect(service.publish(actorA, '00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(
      EventNotFoundError,
    );
    expect(repository.saves).toHaveLength(0);
  });

  it('does not republish a cancelled event', async () => {
    const repository = new InMemoryEventsRepository();
    const service = new EventsService(repository, () => now);
    const created = await service.createDraft(actorA, input);
    repository.records.set(created.id, { ...created, status: 'cancelled' });

    await expect(service.publish(actorA, created.id)).rejects.toBeInstanceOf(EventNotPublishableError);
    expect(repository.saves).toHaveLength(0);
  });

  it('rejects a non-future event even when called outside the form parser', async () => {
    const repository = new InMemoryEventsRepository();
    const service = new EventsService(repository, () => now);

    await expect(service.createDraft(actorA, { ...input, startsAt: now.toISOString() })).rejects.toThrow(
      'starts_at_not_future',
    );
    expect(repository.records.size).toBe(0);
  });
});
