import type { PoolClient } from 'pg';

export type EventId = string;
export type OrganizerId = string;
export type EventStatus = 'draft' | 'published' | 'cancelled';

export interface EventRecord {
  readonly id: EventId;
  readonly organizerId: OrganizerId;
  readonly name: string;
  readonly startsAt: string;
  readonly venue: string;
  readonly capacity: number;
  readonly priceCents: number;
  readonly status: EventStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PublicEvent {
  readonly id: EventId;
  readonly name: string;
  readonly startsAt: string;
  readonly venue: string;
  readonly priceCents: number;
}

export interface CreateEventInput {
  readonly name: string;
  readonly startsAt: string;
  readonly venue: string;
  readonly capacity: number;
  readonly priceCents: number;
}

export interface EventActor {
  readonly id: OrganizerId;
  readonly role: 'organizer';
}

export interface EventQueries {
  findById(eventId: EventId): Promise<EventRecord | null>;
  findOwnedBy(organizerId: OrganizerId, eventId: EventId): Promise<EventRecord | null>;
  listOwnedBy(organizerId: OrganizerId): Promise<readonly EventRecord[]>;
  findPublicById(eventId: EventId): Promise<PublicEvent | null>;
  listPublished(): Promise<readonly PublicEvent[]>;
}

export interface EventCommands {
  createDraft(actor: EventActor, input: CreateEventInput): Promise<EventRecord>;
  publish(actor: EventActor, eventId: EventId): Promise<EventRecord>;
}

export interface TransactionalEventStore {
  findByIdForUpdate(client: PoolClient, eventId: EventId): Promise<EventRecord | null>;
  saveInTransaction(client: PoolClient, event: EventRecord): Promise<void>;
}
