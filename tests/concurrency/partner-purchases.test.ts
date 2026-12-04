import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { closePool, pool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { seedDemoUsers } from '../../src/db/seed.js';
import {
  cleanPartnerEvents,
  createPartnerApiApp,
  createPartnerEvent,
  partnerApiKey,
  publishPartnerEvent,
} from '../fixtures/partner-api.fixtures.js';

const eventIds: string[] = [];

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
});

afterAll(async () => {
  await cleanPartnerEvents(eventIds);
  await closePool();
});

describe('F05 partner purchase concurrency on PostgreSQL', () => {
  it('accepts exactly five of thirty simultaneous HTTP purchases in each of two fresh rounds', async () => {
    const app = createPartnerApiApp();

    for (let round = 0; round < 2; round += 1) {
      const event = await createPartnerEvent({ capacity: 5 });
      eventIds.push(event.id);
      await publishPartnerEvent(event.id, event.organizerId);

      const startedAt = performance.now();
      const responses = await Promise.all(
        Array.from({ length: 30 }, (_, index) =>
          request(app)
            .post(`/api/partner/events/${event.id}/purchases`)
            .set('X-Api-Key', partnerApiKey)
            .set('Content-Type', 'application/json')
            .send({
              buyerEmail: `f05-round-${round}-buyer-${index}@example.test`,
              cardNumber: '4000000000000003',
            }),
        ),
      );
      const elapsedMs = performance.now() - startedAt;
      expect(elapsedMs).toBeLessThan(30_000);
      expect(responses.filter((response) => response.status === 202)).toHaveLength(5);
      expect(responses.filter((response) => response.status === 409)).toHaveLength(25);
      expect(responses.filter((response) => response.status === 500)).toHaveLength(0);
      expect(responses.every((response) => [202, 409].includes(response.status))).toBe(true);

      const persisted = await pool.query<{
        tickets: number;
        pending: number;
        occupied: number;
        jobs: number;
        slowJobs: number;
      }>(
        `SELECT count(DISTINCT t.id)::int AS tickets,
                count(DISTINCT t.id) FILTER (WHERE t.status = 'pending')::int AS pending,
                count(DISTINCT t.id) FILTER (WHERE t.status IN ('pending', 'confirmed'))::int AS occupied,
                count(DISTINCT j.id)::int AS jobs,
                count(DISTINCT j.id) FILTER (WHERE j.state = 'pending' AND j.due_at > t.created_at + interval '34 seconds')::int AS "slowJobs"
         FROM tickets t LEFT JOIN payment_jobs j ON j.ticket_id = t.id
         WHERE t.event_id = $1`,
        [event.id],
      );
      expect(persisted.rows).toEqual([{ tickets: 5, pending: 5, occupied: 5, jobs: 5, slowJobs: 5 }]);
    }
  }, 90_000);
});
