import type { RequestHandler } from 'express';
import type { PartnerService } from './partner.service.js';

export function createPartnerEventsController(service: PartnerService): RequestHandler {
  return async (_req, res, next) => {
    try {
      res.status(200).json(await service.listEvents());
    } catch (error) {
      next(error);
    }
  };
}
