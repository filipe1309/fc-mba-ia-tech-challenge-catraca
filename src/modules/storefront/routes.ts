import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { Pool as PgPool } from 'pg';
import { createAuthMiddleware } from '../identity/auth-middleware.js';
import { csrfProtection, csrfTokenForForm } from '../identity/csrf.js';
import { TicketingDomainError, type PurchaseTicketInput } from '../ticketing/domain/ticket.js';
import type { TicketingService } from '../ticketing/application/ticketing-service.js';
import { TicketingRepository } from '../ticketing/infrastructure/ticketing-repository.js';
import { isValidCardNumber } from './card-validation.js';
import { StorefrontService } from './storefront-service.js';
import { renderEvents, renderParticipantTickets, renderPurchaseForm, renderPurchaseResult, renderRegistrationForm } from './views.js';

export interface StorefrontRouterOptions {
  readonly database: PgPool;
  readonly ticketingService: Pick<TicketingService, 'purchaseTicket'>;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function renderHtml(res: Response, body: string, status = 200): void {
  res.status(status).type('html').send(body);
}

function sendMissing(res: Response): void {
  res.status(404).type('html').send('Not found');
}

function createRequireParticipant(database: PgPool): RequestHandler {
  const requireAuthenticated = createAuthMiddleware(database).requireAuthenticated;
  return (req, res, next) => {
    requireAuthenticated(req, res, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      if (res.headersSent) return;
      if (req.authPrincipal?.role !== 'participant') {
        res.status(403).type('html').send('Forbidden');
        return;
      }
      next();
    });
  };
}

export function createStorefrontRouter(options: StorefrontRouterOptions): Router {
  const router = Router();
  const ticketingRepository = new TicketingRepository(options.database);
  const storefront = new StorefrontService(options.database, ticketingRepository);
  const requireParticipant = createRequireParticipant(options.database);

  router.get('/', async (_req, res, next) => {
    try {
      renderHtml(res, renderEvents(await storefront.listEvents()));
    } catch (error) {
      next(error);
    }
  });

  router.get('/participants/new', csrfTokenForForm, (_req, res) => {
    renderHtml(res, renderRegistrationForm(res.locals.csrfToken ?? ''));
  });

  router.post('/participants', csrfProtection, (req, _res, next) => {
    req.url = '/signup';
    next('router');
  });

  router.post('/logout', requireParticipant, (_req, _res, next) => next('router'));

  router.get('/events/:eventId/purchases/new', requireParticipant, csrfTokenForForm, async (req, res, next) => {
    try {
      const eventId = req.params.eventId;
      if (typeof eventId !== 'string' || !uuidPattern.test(eventId)) {
        sendMissing(res);
        return;
      }
      const event = await storefront.findPublicEvent(eventId);
      if (!event) {
        sendMissing(res);
        return;
      }
      renderHtml(res, renderPurchaseForm(event, res.locals.csrfToken ?? ''));
    } catch (error) {
      next(error);
    }
  });

  router.post('/events/:eventId/purchases', requireParticipant, csrfProtection, async (req, res, next) => {
    try {
      const eventId = req.params.eventId;
      if (typeof eventId !== 'string' || !uuidPattern.test(eventId)) {
        sendMissing(res);
        return;
      }
      const event = await storefront.findPublicEvent(eventId);
      if (!event) {
        sendMissing(res);
        return;
      }
      if (!isValidCardNumber(req.body?.cardNumber)) {
        renderHtml(res, renderPurchaseForm(event, res.locals.csrfToken ?? '', 'Enter a valid 16-digit card number.'), 422);
        return;
      }
      const participant = req.authPrincipal;
      if (!participant || participant.role !== 'participant') {
        res.status(403).type('html').send('Forbidden');
        return;
      }
      const input: PurchaseTicketInput = {
        eventId,
        channel: 'storefront',
        participantUserId: participant.userId,
        buyerEmail: participant.email,
        cardNumber: req.body.cardNumber,
      };
      const purchase = await options.ticketingService.purchaseTicket(input);
      res.redirect(303, `/purchases/${purchase.ticketId}`);
    } catch (error) {
      if (error instanceof TicketingDomainError && error.code === 'sold_out') {
        const eventId = req.params.eventId;
        if (typeof eventId === 'string') {
          const event = await storefront.findPublicEvent(eventId).catch(() => null);
          if (event) {
            renderHtml(res, renderPurchaseForm({ ...event, availableSeats: 0 }, res.locals.csrfToken ?? '', 'Ingressos esgotados'), 409);
            return;
          }
        }
        res.status(409).type('html').send('Ingressos esgotados');
        return;
      }
      if (error instanceof TicketingDomainError && error.code === 'event_not_available') {
        sendMissing(res);
        return;
      }
      if (error instanceof TicketingDomainError && error.code === 'invalid_purchase') {
        renderHtml(res, 'Unable to complete this purchase.', 422);
        return;
      }
      next(error);
    }
  });

  router.get('/my/tickets', requireParticipant, csrfTokenForForm, async (req, res, next) => {
    try {
      const participantId = req.authPrincipal?.userId;
      if (!participantId) {
        res.redirect(303, '/login');
        return;
      }
      res.set('Cache-Control', 'private, no-store');
      renderHtml(res, renderParticipantTickets(await storefront.listParticipantTickets(participantId), res.locals.csrfToken ?? ''));
    } catch (error) {
      next(error);
    }
  });

  router.get('/purchases/:ticketId', requireParticipant, async (req, res, next) => {
    try {
      const participantId = req.authPrincipal?.userId;
      const ticketId = req.params.ticketId;
      if (!participantId || typeof ticketId !== 'string' || !uuidPattern.test(ticketId)) {
        sendMissing(res);
        return;
      }
      const ticket = await storefront.findParticipantTicket(participantId, ticketId);
      if (!ticket) {
        sendMissing(res);
        return;
      }
      res.set('Cache-Control', 'private, no-store');
      renderHtml(res, renderPurchaseResult(ticket));
    } catch (error) {
      next(error);
    }
  });

  router.use((error: unknown, _req: Request, res: Response, next: (error?: unknown) => void) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    res.status(500).type('html').send('Unable to complete this request.');
  });

  return router;
}