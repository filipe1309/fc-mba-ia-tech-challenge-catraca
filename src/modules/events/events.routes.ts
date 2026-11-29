import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import type { Pool as PgPool } from 'pg';
import { createAuthMiddleware } from '../identity/auth-middleware.js';
import { csrfTokenForForm } from '../identity/csrf.js';
import { EventsRepository } from './events.repository.js';
import { EventNotFoundError, EventNotPublishableError, EventsService } from './events.service.js';
import { EventValidationError, parseCreateEventInput } from './events.schema.js';
import {
  renderCreateEventForm,
  renderOwnedEvent,
  renderOwnedEventList,
  renderPublicEvent,
  renderPublicEventList,
} from './events.views.js';
import type { EventActor } from './events.types.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function actorFrom(request: Request): EventActor {
  const principal = request.authPrincipal;
  if (!principal || principal.role !== 'organizer') {
    throw new Error('Organizer middleware did not provide an organizer principal');
  }
  return { id: principal.userId, role: 'organizer' };
}

function formValues(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null) return {};
  const fields = body as Record<string, unknown>;
  return {
    name: fields.name,
    startsAt: fields.startsAt,
    venue: fields.venue,
    capacity: fields.capacity,
    price: fields.price,
  };
}

function sendMissing(res: Response): void {
  res.status(404).json({ error: 'not_found' });
}

export function createEventsRouter(database: PgPool): Router {
  const router = Router();
  const repository = new EventsRepository(database);
  const service = new EventsService(repository);
  const requireOrganizer = createAuthMiddleware(database).requireOrganizer;

  router.get('/events', async (_req, res, next) => {
    try {
      res.type('html').send(renderPublicEventList(await repository.listPublished()));
    } catch (error) {
      next(error);
    }
  });

  router.get('/events/:id', async (req, res, next) => {
    try {
      if (!uuidPattern.test(req.params.id!)) {
        sendMissing(res);
        return;
      }
      const event = await repository.findPublicById(req.params.id!);
      if (!event) {
        sendMissing(res);
        return;
      }
      res.type('html').send(renderPublicEvent(event));
    } catch (error) {
      next(error);
    }
  });

  router.get('/organizer/events', requireOrganizer, async (req, res, next) => {
    try {
      const actor = actorFrom(req);
      res.type('html').send(renderOwnedEventList(await repository.listOwnedBy(actor.id)));
    } catch (error) {
      next(error);
    }
  });

  router.get('/organizer/events/new', requireOrganizer, csrfTokenForForm, (_req, res) => {
    res.type('html').send(renderCreateEventForm(res.locals.csrfToken));
  });

  router.post('/organizer/events', requireOrganizer, async (req, res, next) => {
    try {
      const input = parseCreateEventInput(req.body);
      const event = await service.createDraft(actorFrom(req), input);
      res.redirect(303, `/organizer/events/${event.id}`);
    } catch (error) {
      if (error instanceof EventValidationError) {
        res
          .status(422)
          .type('html')
          .send(renderCreateEventForm(res.locals.csrfToken ?? '', formValues(req.body), error.code));
        return;
      }
      next(error);
    }
  });

  router.get('/organizer/events/:id', requireOrganizer, async (req, res, next) => {
    try {
      const eventId = req.params.id;
      if (typeof eventId !== 'string' || !uuidPattern.test(eventId)) {
        sendMissing(res);
        return;
      }
      const actor = actorFrom(req);
      const event = await repository.findOwnedBy(actor.id, eventId);
      if (!event) {
        sendMissing(res);
        return;
      }
      if (event.status === 'draft') {
        csrfTokenForForm(req, res, (error?: unknown) => {
          if (error) {
            next(error);
            return;
          }
          res.type('html').send(renderOwnedEvent(event, res.locals.csrfToken));
        });
        return;
      }
      res.type('html').send(renderOwnedEvent(event, ''));
    } catch (error) {
      next(error);
    }
  });

  router.post('/organizer/events/:id/publish', requireOrganizer, async (req, res, next) => {
    try {
      const eventId = req.params.id;
      if (typeof eventId !== 'string' || !uuidPattern.test(eventId)) {
        sendMissing(res);
        return;
      }
      const event = await service.publish(actorFrom(req), eventId);
      res.redirect(303, `/organizer/events/${event.id}`);
    } catch (error) {
      if (error instanceof EventNotFoundError) {
        sendMissing(res);
        return;
      }
      if (error instanceof EventNotPublishableError) {
        res.status(409).json({ error: error.code });
        return;
      }
      next(error);
    }
  });

  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    res.status(500).json({ error: 'internal_error' });
  });

  return router;
}
