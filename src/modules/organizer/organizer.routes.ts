import ejs from 'ejs';
import { Router, type Request, type Response, type NextFunction } from 'express';
import type { Pool as PgPool } from 'pg';
import { createAuthMiddleware } from '../identity/auth-middleware.js';
import { csrfProtection, csrfTokenForForm } from '../identity/csrf.js';
import { EventsRepository } from '../events/events.repository.js';
import { EventNotFoundError, EventNotPublishableError, EventsService } from '../events/events.service.js';
import type { EventRecord } from '../events/events.types.js';
import { TicketingService } from '../ticketing/application/ticketing-service.js';
import { TicketingDomainError, type EventSalesSummary } from '../ticketing/domain/ticket.js';
import { TicketingRepository } from '../ticketing/infrastructure/ticketing-repository.js';
import { OrganizerService } from './organizer.service.js';
import { EventValidationError, parseEventEditInput } from './organizer.validation.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const genericNotFound = Object.freeze({ error: 'not_found' });

const listTemplate = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Your events · Catraca</title></head>
<body><main><h1>Your events</h1><p><a href="/organizer/events/new">Create event</a></p><ul><% for (const event of events) { %>
<li><a href="/organizer/events/<%= event.id %>"><%= event.name %></a> — <%= event.status %> — <%= event.venue %> — <time datetime="<%= event.startsAt %>"><%= event.startsAt %></time></li>
<% } %></ul></main></body></html>`;

const managementTemplate = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title><%= event.name %> · Event management</title></head>
<body><main><h1><%= event.name %></h1><p>Status: <%= event.status %></p>
<% if (formError) { %><p role="alert"><%= formError %></p><% } %><% if (checkInResult) { %><p role="status"><%= checkInResult %></p><% } %>
<% if (event.status !== 'cancelled') { %><section><h2>Edit event</h2><form method="post" action="/organizer/events/<%= event.id %>/edit">
<input type="hidden" name="_csrf" value="<%= csrfToken %>">
<label for="name">Name</label><input id="name" name="name" maxlength="120" required value="<%= event.name %>">
<label for="startsAt">Start date and time (ISO-8601 with offset)</label><input id="startsAt" name="startsAt" required value="<%= event.startsAt %>">
<label for="venue">Venue</label><input id="venue" name="venue" maxlength="200" required value="<%= event.venue %>">
<label for="capacity">Capacity</label><input id="capacity" name="capacity" type="number" min="1" step="1" required value="<%= event.capacity %>">
<label for="price">Price in reais</label><input id="price" name="price" inputmode="decimal" required value="<%= (event.priceCents / 100).toFixed(2) %>">
<button type="submit">Save changes</button></form></section><% } %>
<% if (event.status === 'draft') { %><form method="post" action="/organizer/events/<%= event.id %>/publish"><input type="hidden" name="_csrf" value="<%= csrfToken %>"><button type="submit">Publish event</button></form><% } %>
<% if (event.status === 'published') { %><form method="post" action="/organizer/events/<%= event.id %>/cancel"><input type="hidden" name="_csrf" value="<%= csrfToken %>"><button type="submit">Cancel event</button></form><% } %>
<section><h2>Check in ticket</h2><form method="post" action="/organizer/events/<%= event.id %>/check-in"><input type="hidden" name="_csrf" value="<%= csrfToken %>"><label for="code">Ticket code</label><input id="code" name="code" autocomplete="off" required><button type="submit">Check in</button></form></section>
<section><h2>Dashboard</h2><dl><dt>Confirmados</dt><dd><%= summary.confirmed %></dd><dt>Pendentes</dt><dd><%= summary.pending %></dd><dt>Check-ins</dt><dd><%= summary.checkIns %></dd><dt>Vagas disponíveis</dt><dd><%= summary.availableSeats %></dd><dt>Receita</dt><dd><%= revenue %></dd><dt>Estornados</dt><dd><%= summary.refunded %></dd></dl></section>
</main></body></html>`;

function renderList(events: readonly EventRecord[]): string {
  return ejs.render(listTemplate, { events });
}

function renderManagement(
  event: EventRecord,
  summary: EventSalesSummary,
  csrfToken: string,
  options: { formError?: string; checkInResult?: string } = {},
): string {
  return ejs.render(managementTemplate, {
    event,
    summary,
    csrfToken,
    formError: options.formError ?? '',
    checkInResult: options.checkInResult ?? '',
    revenue: new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(summary.revenueCents / 100),
  });
}

function eventIdFrom(request: Request): string | undefined {
  const eventId = request.params.id;
  return typeof eventId === 'string' && uuidPattern.test(eventId) ? eventId : undefined;
}

function sendMissing(response: Response): void {
  response.status(404).json(genericNotFound);
}

function validationMessage(error: EventValidationError): string {
  const messages: Record<string, string> = {
    invalid_name: 'Name must be present and 120 characters or fewer.',
    invalid_starts_at: 'Enter a valid ISO-8601 start date with an explicit UTC offset.',
    starts_at_not_future: 'Start date must be in the future.',
    invalid_venue: 'Venue must be present and 200 characters or fewer.',
    invalid_capacity: 'Capacity must be a whole number greater than zero.',
    invalid_price: 'Price must be a positive amount with at most two decimal places.',
  };
  return messages[error.code] ?? 'Event details are invalid.';
}

function organizerIdFrom(request: Request): string {
  const principal = request.authPrincipal;
  if (!principal || principal.role !== 'organizer') {
    throw new Error('Organizer middleware did not provide an organizer principal');
  }
  return principal.userId;
}

export interface OrganizerRouterServices {
  readonly eventsRepository?: EventsRepository;
  readonly eventsService?: EventsService;
  readonly ticketingService?: TicketingService;
}

/**
 * Creates the server-rendered organizer routes. Mount with `app.use('/organizer', router)`.
 * Dependencies default to the real F02 and F03 PostgreSQL-backed providers.
 */
export function createOrganizerRouter(database: PgPool, services: OrganizerRouterServices = {}): Router {
  const router = Router();
  const eventsRepository = services.eventsRepository ?? new EventsRepository(database);
  const eventsService = services.eventsService ?? new EventsService(eventsRepository);
  const ticketingService = services.ticketingService ?? new TicketingService(new TicketingRepository(database));
  const organizerService = new OrganizerService(eventsRepository, eventsService, ticketingService);
  const requireOrganizer = createAuthMiddleware(database).requireOrganizer;

  router.use(csrfProtection);

  router.get('/events', requireOrganizer, async (request, response, next) => {
    try {
      const events = await organizerService.listEvents(organizerIdFrom(request));
      response.type('html').send(renderList(events));
    } catch (error) {
      next(error);
    }
  });

  router.get('/events/new', (_request, _response, next) => next('router'));

  router.get('/events/:id', requireOrganizer, csrfTokenForForm, async (request, response, next) => {
    try {
      const eventId = eventIdFrom(request);
      if (!eventId) {
        sendMissing(response);
        return;
      }
      const dashboard = await organizerService.getDashboard(organizerIdFrom(request), eventId);
      if (!dashboard) {
        sendMissing(response);
        return;
      }
      response.type('html').send(renderManagement(dashboard.event, dashboard.summary, response.locals.csrfToken));
    } catch (error) {
      next(error);
    }
  });

  router.post('/events/:id/edit', requireOrganizer, csrfTokenForForm, async (request, response, next) => {
    try {
      const eventId = eventIdFrom(request);
      if (!eventId) {
        sendMissing(response);
        return;
      }
      const organizerId = organizerIdFrom(request);
      const event = await organizerService.findOwnedEvent(organizerId, eventId);
      if (!event) {
        sendMissing(response);
        return;
      }

      let input: ReturnType<typeof parseEventEditInput>;
      try {
        input = parseEventEditInput(request.body);
      } catch (error) {
        if (!(error instanceof EventValidationError)) throw error;
        const summary = await ticketingService.getEventSalesSummary(event.id);
        response.status(422).type('html').send(renderManagement(event, summary, response.locals.csrfToken, {
          formError: validationMessage(error),
        }));
        return;
      }

      const updated = await organizerService.editEvent(organizerId, event.id, input);
      if (!updated) {
        sendMissing(response);
        return;
      }
      response.redirect(303, `/organizer/events/${event.id}`);
    } catch (error) {
      if (error instanceof TicketingDomainError && error.code === 'capacity_below_occupancy') {
        response.status(409).type('html').send('Capacity cannot be lower than current occupancy.');
        return;
      }
      if (error instanceof TicketingDomainError && error.code === 'event_not_editable') {
        response.status(409).type('html').send('Event cannot be edited in its current state.');
        return;
      }
      next(error);
    }
  });

  router.post('/events/:id/publish', requireOrganizer, async (request, response, next) => {
    try {
      const eventId = eventIdFrom(request);
      if (!eventId) {
        sendMissing(response);
        return;
      }
      const event = await organizerService.publishEvent(organizerIdFrom(request), eventId);
      response.redirect(303, `/organizer/events/${event.id}`);
    } catch (error) {
      if (error instanceof EventNotFoundError) {
        sendMissing(response);
        return;
      }
      if (error instanceof EventNotPublishableError) {
        response.status(409).json({ error: 'event_not_publishable' });
        return;
      }
      next(error);
    }
  });

  router.post('/events/:id/cancel', requireOrganizer, async (request, response, next) => {
    try {
      const eventId = eventIdFrom(request);
      if (!eventId) {
        sendMissing(response);
        return;
      }
      const organizerId = organizerIdFrom(request);
      const cancelled = await organizerService.cancelEvent(organizerId, eventId);
      if (!cancelled) {
        sendMissing(response);
        return;
      }
      response.redirect(303, `/organizer/events/${eventId}`);
    } catch (error) {
      if (error instanceof TicketingDomainError && error.code === 'event_not_editable') {
        response.status(409).json({ error: 'event_not_cancellable' });
        return;
      }
      next(error);
    }
  });

  router.post('/events/:id/check-in', requireOrganizer, csrfTokenForForm, async (request, response, next) => {
    try {
      const eventId = eventIdFrom(request);
      if (!eventId) {
        sendMissing(response);
        return;
      }
      const organizerId = organizerIdFrom(request);
      const result = await organizerService.checkIn(organizerId, eventId, typeof request.body?.code === 'string' ? request.body.code : '');
      if (!result) {
        sendMissing(response);
        return;
      }
      const dashboard = await organizerService.getDashboard(organizerId, result.event.id);
      if (!dashboard) {
        sendMissing(response);
        return;
      }
      response.type('html').send(renderManagement(dashboard.event, dashboard.summary, response.locals.csrfToken, {
        checkInResult: result.result.result,
      }));
    } catch (error) {
      next(error);
    }
  });

  router.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    response.status(500).json({ error: 'internal_error' });
  });

  return router;
}
