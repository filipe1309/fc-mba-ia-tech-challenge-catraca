import express, { type ErrorRequestHandler, type Router } from 'express';
import type { Pool as PgPool } from 'pg';
import { createPartnerApiKeyAuth } from '../identity/auth-middleware.js';
import { createPartnerEventsController } from './partner-events.controller.js';
import { createPartnerPurchasesController } from './partner-purchases.controller.js';
import { PartnerService } from './partner.service.js';
import { createPartnerTicketsController } from './partner-tickets.controller.js';

export interface PartnerRouterOptions {
  readonly database: PgPool;
  readonly apiKey: string;
}

export function createPartnerRouter(options: PartnerRouterOptions): Router {
  const router = express.Router();
  const service = new PartnerService(options.database);
  router.use(createPartnerApiKeyAuth(options.apiKey));
  router.use(express.json({ limit: '32kb' }));
  router.get('/events', createPartnerEventsController(service));
  router.post('/events/:eventId/purchases', createPartnerPurchasesController(service));
  router.get('/tickets/:ticketId', createPartnerTicketsController(service));

  const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    if (res.headersSent) return;
    if (
      typeof error === 'object' &&
      error !== null &&
      'status' in error &&
      (error.status === 400 || error.status === 413)
    ) {
      res.status(422).json({ error: 'invalid_request' });
      return;
    }
    res.status(500).json({ error: 'internal_error' });
  };
  router.use(errorHandler);
  return router;
}
