import type { Pool as PgPool, PoolClient } from 'pg';
import type { EventsRepositoryPort } from './events.service.js';
import type {
  CreateEventInput,
  EventId,
  EventQueries,
  EventRecord,
  OrganizerId,
  PublicEvent,
  TransactionalEventStore,
} from './events.types.js';

interface EventRow {
  id: string;
  organizer_id: string;
  name: string;
  starts_at: Date;
  venue: string;
  capacity: number;
  price_cents: number;
  status: EventRecord['status'];
  created_at: Date;
  updated_at: Date;
}

interface PublicEventRow {
  id: string;
  name: string;
  starts_at: Date;
  venue: string;
  price_cents: number;
}

const eventColumns = `id, organizer_id, name, starts_at, venue, capacity,
  price_cents, status, created_at, updated_at`;

function mapEvent(row: EventRow): EventRecord {
  return Object.freeze({
    id: row.id,
    organizerId: row.organizer_id,
    name: row.name,
    startsAt: row.starts_at.toISOString(),
    venue: row.venue,
    capacity: row.capacity,
    priceCents: row.price_cents,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

function mapPublicEvent(row: PublicEventRow): PublicEvent {
  return Object.freeze({
    id: row.id,
    name: row.name,
    startsAt: row.starts_at.toISOString(),
    venue: row.venue,
    priceCents: row.price_cents,
  });
}

export class EventsRepository implements EventQueries, TransactionalEventStore, EventsRepositoryPort {
  constructor(private readonly database: PgPool) {}

  async createDraft(
    organizerId: OrganizerId,
    input: CreateEventInput,
    timestamp: Date,
  ): Promise<EventRecord> {
    const result = await this.database.query<EventRow>(
      `INSERT INTO events (organizer_id, name, starts_at, venue, capacity, price_cents, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'draft', $7, $7) RETURNING ${eventColumns}`,
      [organizerId, input.name, input.startsAt, input.venue, input.capacity, input.priceCents, timestamp],
    );
    return mapEvent(result.rows[0]!);
  }

  async findById(eventId: EventId): Promise<EventRecord | null> {
    const result = await this.database.query<EventRow>(
      `SELECT ${eventColumns} FROM events WHERE id = $1`,
      [eventId],
    );
    return result.rows[0] ? mapEvent(result.rows[0]) : null;
  }

  async findOwnedBy(organizerId: OrganizerId, eventId: EventId): Promise<EventRecord | null> {
    const result = await this.database.query<EventRow>(
      `SELECT ${eventColumns} FROM events WHERE organizer_id = $1 AND id = $2`,
      [organizerId, eventId],
    );
    return result.rows[0] ? mapEvent(result.rows[0]) : null;
  }

  async listOwnedBy(organizerId: OrganizerId): Promise<readonly EventRecord[]> {
    const result = await this.database.query<EventRow>(
      `SELECT ${eventColumns} FROM events WHERE organizer_id = $1 ORDER BY created_at DESC, id ASC`,
      [organizerId],
    );
    return result.rows.map(mapEvent);
  }

  async findPublicById(eventId: EventId): Promise<PublicEvent | null> {
    const result = await this.database.query<PublicEventRow>(
      `SELECT id, name, starts_at, venue, price_cents FROM events
       WHERE id = $1 AND status = 'published'`,
      [eventId],
    );
    return result.rows[0] ? mapPublicEvent(result.rows[0]) : null;
  }

  async listPublished(): Promise<readonly PublicEvent[]> {
    const result = await this.database.query<PublicEventRow>(
      `SELECT id, name, starts_at, venue, price_cents FROM events
       WHERE status = 'published' ORDER BY starts_at ASC, id ASC`,
    );
    return result.rows.map(mapPublicEvent);
  }

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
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

  async findByIdForUpdate(client: PoolClient, eventId: EventId): Promise<EventRecord | null> {
    const result = await client.query<EventRow>(
      `SELECT ${eventColumns} FROM events WHERE id = $1 FOR UPDATE`,
      [eventId],
    );
    return result.rows[0] ? mapEvent(result.rows[0]) : null;
  }

  async saveInTransaction(client: PoolClient, event: EventRecord): Promise<void> {
    const result = await client.query(
      `UPDATE events
       SET name = $2, starts_at = $3, venue = $4, capacity = $5,
           price_cents = $6, status = $7, updated_at = $8
       WHERE id = $1 AND organizer_id = $9`,
      [
        event.id,
        event.name,
        event.startsAt,
        event.venue,
        event.capacity,
        event.priceCents,
        event.status,
        event.updatedAt,
        event.organizerId,
      ],
    );
    if (result.rowCount !== 1) throw new Error('transactional_event_write_failed');
  }
}
