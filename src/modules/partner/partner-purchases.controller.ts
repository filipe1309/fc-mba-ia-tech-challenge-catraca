import type { RequestHandler } from 'express';
import { TicketingDomainError } from '../ticketing/domain/ticket.js';
import { partnerPurchaseSchema } from './partner.schemas.js';
import type { PartnerService } from './partner.service.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createPartnerPurchasesController(service: PartnerService): RequestHandler {
  return async (req, res, next) => {
    const parsed = partnerPurchaseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'invalid_request' });
      return;
    }

    const eventId = req.params.eventId;
    if (typeof eventId !== 'string' || !UUID_PATTERN.test(eventId)) {
      res.status(404).json({ error: 'event_not_available' });
      return;
    }

    try {
      const event = await service.findPurchasableEvent(eventId);
      if (!event) {
        res.status(404).json({ error: 'event_not_available' });
        return;
      }

      const result = await service.purchase({
        eventId,
        buyerEmail: parsed.data.buyerEmail,
        cardNumber: parsed.data.cardNumber,
      });
      res.status(202).json({ ticketId: result.ticketId, code: result.code, status: 'pending' });
    } catch (error) {
      if (error instanceof TicketingDomainError) {
        if (error.code === 'event_not_available') {
          res.status(404).json({ error: 'event_not_available' });
          return;
        }
        if (error.code === 'sold_out') {
          res.status(409).json({ error: 'sold_out' });
          return;
        }
        if (error.code === 'invalid_purchase') {
          res.status(422).json({ error: 'invalid_request' });
          return;
        }
      }
      next(error);
    }
  };
}
