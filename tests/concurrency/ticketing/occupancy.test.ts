import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { EventsRepository } from '../../../src/modules/events/events.repository.js';
import { EventsService } from '../../../src/modules/events/events.service.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';
import { TicketingDomainError } from '../../../src/modules/ticketing/domain/ticket.js';

let organizerId: string;
let participantId: string;
const eventIds: string[] = [];

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
  const organizer = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1',
    ['organizador-a@catraca.local'],
  );
  const participant = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1',
    ['participante@catraca.local'],
  );
  organizerId = organizer.rows[0]!.id;
  participantId = participant.rows[0]!.id;
});

afterAll(async () => {
  if (eventIds.length > 0) {
    await pool.query(
      'DELETE FROM payment_jobs WHERE ticket_id IN (SELECT id FROM tickets WHERE event_id = ANY($1::uuid[]))',
      [eventIds],
    );
    await pool.query('DELETE FROM tickets WHERE event_id = ANY($1::uuid[])', [eventIds]);
    await pool.query('DELETE FROM events WHERE id = ANY($1::uuid[])', [eventIds]);
  }
  await closePool();
});

async function createPublishedEvent(): Promise<string> {
  const events = new EventsService(new EventsRepository(pool));
  const actor = { id: organizerId, role: 'organizer' as const };
  const created = await events.createDraft(actor, {
    name: `F03-concurrency-${randomUUID()}`,
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    venue: 'Concurrent Hall',
    capacity: 5,
    priceCents: 2_500,
  });
  await events.publish(actor, created.id);
  eventIds.push(created.id);
  return created.id;
}

describe('F03 PostgreSQL occupancy serialization', () => {
  it('accepts exactly five of thirty simultaneous reservations in two fresh-event rounds', async () => {
    const repository = new TicketingRepository(pool);
    const service = new TicketingService(repository, {
      schedulePayment: () => ({ outcome: 'approved', delayMs: 35_000 }),
    });

    for (let round = 0; round < 2; round += 1) {
      const eventId = await createPublishedEvent();
      const attempts = await Promise.allSettled(
        Array.from({ length: 30 }, (_, index) => service.purchaseTicket({
          eventId,
          channel: 'storefront',
          participantUserId: participantId,
          buyerEmail: `buyer-${round}-${index}@example.test`,
          cardNumber: '1111111111110001',
        })),
      );
      const accepted = attempts.filter((attempt) => attempt.status === 'fulfilled');
      const rejected = attempts.filter((attempt) => attempt.status === 'rejected');
      expect(accepted).toHaveLength(5);
      expect(rejected).toHaveLength(25);
      expect(rejected.every((attempt) => attempt.status === 'rejected' &&
        attempt.reason instanceof TicketingDomainError && attempt.reason.code === 'sold_out')).toBe(true);

      const counts = await pool.query(
        `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = $1) AS tickets,
                (SELECT count(*)::int FROM tickets WHERE event_id = $1 AND status IN ('pending', 'confirmed')) AS occupied,
                (SELECT count(*)::int FROM payment_jobs j JOIN tickets t ON t.id = j.ticket_id WHERE t.event_id = $1) AS jobs`,
        [eventId],
      );
      expect(counts.rows).toEqual([{ tickets: 5, occupied: 5, jobs: 5 }]);
    }
  });
});
