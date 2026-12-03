import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';
import type { TicketingRepositoryPort } from '../../../src/modules/ticketing/infrastructure/ticketing-repository.js';

const eventId = '00000000-0000-4000-8000-000000000001';

function repositoryWithSyntheticTicket(): TicketingRepositoryPort {
  const ticket = {
    id: '00000000-0000-4000-8000-000000000002',
    eventId,
    participantUserId: null,
    buyerEmail: 'synthetic@example.test',
    channel: 'partner' as const,
    code: 'SYNTHETIC',
    status: 'declined' as const,
    checkedIn: true,
    pricePaidCents: 2_500,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    checkedInAt: new Date(0).toISOString(),
  };
  return {
    transaction: <T>(work: (client: PoolClient) => Promise<T>) => work({} as PoolClient),
    findEventForUpdate: vi.fn().mockResolvedValue({
      id: eventId,
      organizerId: '00000000-0000-4000-8000-000000000003',
      name: 'Synthetic precedence',
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      venue: 'Test venue',
      capacity: 1,
      priceCents: 2_500,
      status: 'published',
    }),
    findTicketByCodeForUpdate: vi.fn().mockResolvedValue(ticket),
    checkInTicket: vi.fn().mockResolvedValue(true),
  } as unknown as TicketingRepositoryPort;
}

describe('R10 check-in precedence for synthetic combined states', () => {
  it('reports not confirmed before already used when both conditions are true', async () => {
    const repository = repositoryWithSyntheticTicket();
    const result = await new TicketingService(repository).checkInTicket({ eventId, code: 'SYNTHETIC' });

    expect(result).toEqual({ result: 'Ingresso não confirmado' });
    expect(repository.checkInTicket).not.toHaveBeenCalled();
  });
});
