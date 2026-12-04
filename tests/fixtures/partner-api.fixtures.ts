import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Pool as PgPool } from 'pg';
import { pool } from '../../src/db/pool.js';
import { EventsRepository } from '../../src/modules/events/events.repository.js';
import { EventsService } from '../../src/modules/events/events.service.js';
import type { CreateEventInput } from '../../src/modules/events/events.types.js';
import { TicketingService } from '../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../../src/modules/ticketing/infrastructure/ticketing-repository.js';
import { createPartnerRouter } from '../../src/modules/partner/partner.router.js';

export const partnerApiKey = process.env.PARTNER_API_KEY ?? 'catraca-local-partner-key';

export function createPartnerApiApp(database: PgPool = pool): express.Express {
  const app = express();
  app.use('/api/partner', createPartnerRouter({ database, apiKey: partnerApiKey }));
  return app;
}

export async function createPartnerEvent(
  input: Partial<CreateEventInput> = {},
  organizerEmail = 'organizador-a@catraca.local',
  clock: () => Date = () => new Date(),
): Promise<{ readonly id: string; readonly organizerId: string }> {
  const organizer = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1 AND role = \'organizer\'',
    [organizerEmail],
  );
  const organizerId = organizer.rows[0]?.id;
  if (!organizerId) throw new Error('test_organizer_missing');

  const service = new EventsService(new EventsRepository(pool), clock);
  const actor = { id: organizerId, role: 'organizer' as const };
  const event = await service.createDraft(actor, {
    name: input.name ?? `F05-${randomUUID()}`,
    startsAt: input.startsAt ?? new Date(Date.now() + 86_400_000).toISOString(),
    venue: input.venue ?? 'Partner API Hall',
    capacity: input.capacity ?? 5,
    priceCents: input.priceCents ?? 2_500,
  });
  return { id: event.id, organizerId };
}

export async function publishPartnerEvent(eventId: string, organizerId: string): Promise<void> {
  const events = new EventsService(new EventsRepository(pool));
  await events.publish({ id: organizerId, role: 'organizer' }, eventId);
}

export async function cleanPartnerEvents(eventIds: readonly string[]): Promise<void> {
  if (eventIds.length === 0) return;
  await pool.query(
    'DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = ANY($1::uuid[]))',
    [eventIds],
  );
  await pool.query('DELETE FROM tickets WHERE event_id = ANY($1::uuid[])', [eventIds]);
  await pool.query('DELETE FROM events WHERE id = ANY($1::uuid[])', [eventIds]);
}

export async function cancelPartnerEvent(eventId: string, organizerId: string): Promise<void> {
  const ticketing = new TicketingService(new TicketingRepository(pool));
  await ticketing.cancelEvent({ eventId, organizerId });
}
