import { describe, expect, it } from 'vitest';
import { InvalidTicketTransitionError, transitionTicketStatus } from '../../../../src/modules/ticketing/domain/ticket.js';

describe('ticket status transitions', () => {
  it.each([
    ['pending', 'confirmed'],
    ['pending', 'declined'],
    ['pending', 'cancelled'],
    ['confirmed', 'refunded'],
  ] as const)('allows %s -> %s', (from, to) => {
    expect(transitionTicketStatus(from, to)).toBe(to);
  });

  it.each([
    ['declined', 'pending'],
    ['cancelled', 'confirmed'],
    ['refunded', 'pending'],
    ['confirmed', 'declined'],
  ] as const)('rejects terminal or unsupported transition %s -> %s', (from, to) => {
    expect(() => transitionTicketStatus(from, to)).toThrow(InvalidTicketTransitionError);
  });

  it('keeps check-in independent from the ticket status', () => {
    expect(transitionTicketStatus('confirmed', 'confirmed')).toBe('confirmed');
  });
});
