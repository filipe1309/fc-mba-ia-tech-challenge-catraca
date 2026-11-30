import type { RequestHandler } from 'express';
import type { PartnerService } from './partner.service.js';

export function createPartnerTicketsController(service: PartnerService): RequestHandler {
  return async (req, res, next) => {
    const ticketId = req.params.ticketId;
    if (typeof ticketId !== 'string') {
      res.status(404).json({ error: 'ticket_not_found' });
      return;
    }

    try {
      const ticket = await service.findTicket(ticketId);
      if (!ticket) {
        res.status(404).json({ error: 'ticket_not_found' });
        return;
      }
      res.status(200).json({
        ticketId: ticket.id,
        code: ticket.code,
        eventId: ticket.eventId,
        status: ticket.status,
        checkedIn: ticket.checkedIn,
      });
    } catch (error) {
      next(error);
    }
  };
}
