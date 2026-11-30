import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { closePool, pool } from '../../../src/db/pool.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { seedDemoUsers } from '../../../src/db/seed.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';
import {
  cleanPartnerEvents,
  createPartnerApiApp,
  createPartnerEvent,
  partnerApiKey,
  publishPartnerEvent,
} from '../../fixtures/partner-api.fixtures.js';

const eventIds: string[] = [];

beforeAll(async () => {
  await runMigrations(pool);
  await seedDemoUsers(pool);
});

afterAll(async () => {
  await cleanPartnerEvents(eventIds);
  await closePool();
});

describe('F05 real F03 ticketing integration', () => {
  it('commits a shared pending ticket and default 35-second payment job before responding', async () => {
    const event = await createPartnerEvent({ capacity: 2 });
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);
    const startedAt = performance.now();
    const response = await request(createPartnerApiApp())
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send({ buyerEmail: 'gateway-slow@example.test', cardNumber: '4000000000000003' });
    expect(response.status, response.text).toBe(202);

    expect(performance.now() - startedAt).toBeLessThan(30_000);
    const persisted = await pool.query<{
      channel: string;
      participant_user_id: string | null;
      status: string;
      job_state: string;
      payment_outcome: string;
      slow_delay: boolean;
      has_card: boolean;
    }>(
      `SELECT t.channel, t.participant_user_id, t.status, j.state AS job_state, j.outcome AS payment_outcome,
              j.due_at > t.created_at + interval '34 seconds' AS slow_delay,
              to_jsonb(t) ? 'card_number' AS has_card
       FROM tickets t JOIN payment_jobs j ON j.ticket_id = t.id
       WHERE t.id = $1`,
      [response.body.ticketId],
    );
    expect(persisted.rows).toEqual([{
      channel: 'partner',
      participant_user_id: null,
      status: 'pending',
      job_state: 'pending',
      payment_outcome: 'approved',
      slow_delay: true,
      has_card: false,
    }]);

    const ticketResponse = await request(createPartnerApiApp())
      .get(`/api/partner/tickets/${response.body.ticketId}`)
      .set('X-Api-Key', partnerApiKey)
      .expect(200);
    expect(ticketResponse.body).toEqual({
      ticketId: response.body.ticketId,
      code: response.body.code,
      eventId: event.id,
      status: 'pending',
      checkedIn: false,
    });
  });

  it('reads an internally created F03 ticket through the same public projection', async () => {
    const event = await createPartnerEvent({ capacity: 2 });
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);
    const participant = await pool.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1 AND role = \'participant\'',
      ['participante@catraca.local'],
    );
    const internal = await new TicketingService(new TicketingRepository(pool)).purchaseTicket({
      eventId: event.id,
      channel: 'storefront',
      participantUserId: participant.rows[0]!.id,
      buyerEmail: 'internal-buyer@example.test',
      cardNumber: '4000000000000003',
    });

    const response = await request(createPartnerApiApp())
      .get(`/api/partner/tickets/${internal.ticketId}`)
      .set('X-Api-Key', partnerApiKey);
    expect(response.status, response.text).toBe(200);
    expect(response.body).toEqual({
      ticketId: internal.ticketId,
      code: internal.code,
      eventId: event.id,
      status: 'pending',
      checkedIn: false,
    });
  });
});
