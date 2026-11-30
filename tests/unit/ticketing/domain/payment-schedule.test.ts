import { describe, expect, it } from 'vitest';
import { TicketingDomainError } from '../../../../src/modules/ticketing/domain/ticket.js';
import { schedulePayment } from '../../../../src/modules/ticketing/domain/payment-schedule.js';

describe('payment schedule', () => {
  it.each([
    ['1111111111110001', 'approved', 2_500],
    ['1111111111110002', 'declined', 2_500],
    ['1111111111110003', 'approved', 35_000],
    ['1111111111110004', 'declined', 35_000],
    ['1111111111119999', 'declined', 2_500],
  ] as const)('maps only the transient suffix for %s', (cardNumber, outcome, delayMs) => {
    expect(schedulePayment(cardNumber)).toEqual({ outcome, delayMs });
  });

  it.each(['123', '111111111111000X', '１１１１１１１１１１１１０００１'])('rejects invalid card input without echoing it: %s', (cardNumber) => {
    try {
      schedulePayment(cardNumber);
      throw new Error('expected validation error');
    } catch (error) {
      expect(error).toBeInstanceOf(TicketingDomainError);
      expect((error as Error).message).toBe('invalid_purchase');
      expect((error as Error).message).not.toContain(cardNumber);
    }
  });

  it('returns no card data in the schedule result', () => {
    const result = schedulePayment('1111111111110001');
    expect(Object.keys(result).sort()).toEqual(['delayMs', 'outcome']);
  });
});
