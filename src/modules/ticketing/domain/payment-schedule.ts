import { TicketingDomainError } from './ticket.js';

export type PaymentOutcome = 'approved' | 'declined';

export interface PaymentSchedule {
  readonly outcome: PaymentOutcome;
  readonly delayMs: number;
}

const CARD_NUMBER_PATTERN = /^[0-9]{16}$/;
const QUICK_DELAY_MS = 2_500;
const SLOW_DELAY_MS = 35_000;

export function schedulePayment(cardNumber: string): PaymentSchedule {
  if (!CARD_NUMBER_PATTERN.test(cardNumber)) throw new TicketingDomainError('invalid_purchase');

  const suffix = cardNumber.slice(-4);
  const schedule: PaymentSchedule = {
    outcome: suffix === '0001' || suffix === '0003' ? 'approved' : 'declined',
    delayMs: suffix === '0003' || suffix === '0004' ? SLOW_DELAY_MS : QUICK_DELAY_MS,
  };
  return Object.freeze(schedule);
}
