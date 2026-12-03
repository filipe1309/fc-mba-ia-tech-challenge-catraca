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

describe('GET /api/partner/tickets/:ticketId contract', () => {
  it('projects partner and storefront tickets identically without exposing buyer identity', async () => {
    const event = await createPartnerEvent({ capacity: 4 });
    eventIds.push(event.id);
    await publishPartnerEvent(event.id, event.organizerId);
    const app = createPartnerApiApp();
    const payload = { buyerEmail: 'participante@catraca.local', cardNumber: '4000000000000003' };
    const partnerPurchase = await request(app)
      .post(`/api/partner/events/${event.id}/purchases`)
      .set('X-Api-Key', partnerApiKey)
      .send(payload)
      .expect(202);

    const participant = await pool.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1 AND role = \'participant\'',
      ['participante@catraca.local'],
    );
    const storefrontPurchase = await new TicketingService(new TicketingRepository(pool)).purchaseTicket({
      eventId: event.id,
      channel: 'storefront',
      participantUserId: participant.rows[0]!.id,
      buyerEmail: 'participante@catraca.local',
      cardNumber: '4000000000000003',
    });

    for (const ticketId of [partnerPurchase.body.ticketId, storefrontPurchase.ticketId]) {
      const response = await request(app)
        .get(`/api/partner/tickets/${ticketId}`)
        .set('X-Api-Key', partnerApiKey)
        .expect(200);
      expect(Object.keys(response.body).sort()).toEqual(['checkedIn', 'code', 'eventId', 'status', 'ticketId']);
      expect(response.body).toMatchObject({ eventId: event.id, status: 'pending', checkedIn: false });
      expect(JSON.stringify(response.body)).not.toContain('buyerEmail');
      expect(JSON.stringify(response.body)).not.toContain('participante@catraca.local');
    }

    const partnerTicket = await pool.query<{ participant_user_id: string | null }>(
      'SELECT participant_user_id FROM tickets WHERE id = $1',
      [partnerPurchase.body.ticketId],
    );
    expect(partnerTicket.rows).toEqual([{ participant_user_id: null }]);

    const participantTickets = await pool.query<{ id: string }>(
      'SELECT id FROM tickets WHERE participant_user_id = $1 ORDER BY id',
      [participant.rows[0]!.id],
    );
    const participantTicketIds = participantTickets.rows.map((ticket) => ticket.id);
    expect(participantTicketIds).toContain(storefrontPurchase.ticketId);
    expect(participantTicketIds).not.toContain(partnerPurchase.body.ticketId);
  });

  it('returns the identical not-found contract for malformed and unknown ticket identifiers', async () => {
    const app = createPartnerApiApp();
    const responses = await Promise.all(['malformed-id', '00000000-0000-4000-8000-000000000001'].map((ticketId) =>
      request(app)
        .get(`/api/partner/tickets/${ticketId}`)
        .set('X-Api-Key', partnerApiKey),
    ));

    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: 'ticket_not_found' });
    }
  });
});
