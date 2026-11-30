export type TicketStatus = 'pending' | 'confirmed' | 'declined' | 'cancelled' | 'refunded';
export type TicketChannel = 'storefront' | 'partner';

export type TicketingErrorCode =
  | 'invalid_purchase'
  | 'event_not_available'
  | 'sold_out'
  | 'capacity_below_occupancy'
  | 'event_not_editable'
  | 'ticket_not_found'
  | 'ticket_code_collision'
  | 'ticket_transition_invalid';

export class TicketingDomainError extends Error {
  constructor(readonly code: TicketingErrorCode) {
    super(code);
    this.name = 'TicketingDomainError';
  }
}

export class InvalidTicketTransitionError extends TicketingDomainError {
  readonly from: TicketStatus;
  readonly to: TicketStatus;

  constructor(from: TicketStatus, to: TicketStatus) {
    super('ticket_transition_invalid');
    this.name = 'InvalidTicketTransitionError';
    this.from = from;
    this.to = to;
  }
}

export interface PurchaseTicketInput {
  readonly eventId: string;
  readonly channel: TicketChannel;
  readonly participantUserId?: string;
  readonly buyerEmail: string;
  readonly cardNumber: string;
}

export interface PurchaseResult {
  readonly ticketId: string;
  readonly code: string;
  readonly eventId: string;
  readonly status: 'pending';
  readonly pricePaidCents: number;
}

export interface TicketRecord {
  readonly id: string;
  readonly eventId: string;
  readonly participantUserId: string | null;
  readonly buyerEmail: string;
  readonly channel: TicketChannel;
  readonly code: string;
  readonly status: TicketStatus;
  readonly checkedIn: boolean;
  readonly pricePaidCents: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly checkedInAt: string | null;
}

export interface EventSalesSummary {
  readonly confirmed: number;
  readonly pending: number;
  readonly checkIns: number;
  readonly availableSeats: number;
  readonly revenueCents: number;
  readonly refunded: number;
}

const allowedTransitions: Readonly<Record<TicketStatus, readonly TicketStatus[]>> = {
  pending: ['confirmed', 'declined', 'cancelled'],
  confirmed: ['refunded'],
  declined: [],
  cancelled: [],
  refunded: [],
};

export function transitionTicketStatus(from: TicketStatus, to: TicketStatus): TicketStatus {
  if (from === to) return from;
  if (!allowedTransitions[from].includes(to)) throw new InvalidTicketTransitionError(from, to);
  return to;
}
