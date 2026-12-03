import ejs from 'ejs';
import express, { type ErrorRequestHandler, type Router } from 'express';
import type { Pool as PgPool } from 'pg';
import { loadConfig, type AppConfig } from './config.js';
import { pool } from './db/pool.js';
import { createAuthMiddleware, createPartnerApiKeyAuth } from './modules/identity/auth-middleware.js';
import { csrfProtection } from './modules/identity/csrf.js';
import { createIdentityRouter } from './modules/identity/routes.js';
import { createSessionMiddleware } from './modules/identity/session-store.js';
import { createEventsRouter } from './modules/events/events.routes.js';
import { createOrganizerRouter } from './modules/organizer/organizer.routes.js';
import { createPartnerRouter } from './modules/partner/partner.router.js';
import { createStorefrontRouter } from './modules/storefront/routes.js';
import { TicketingService } from './modules/ticketing/application/ticketing-service.js';
import { TicketingRepository } from './modules/ticketing/infrastructure/ticketing-repository.js';
import { TicketingMetrics } from './modules/ticketing/infrastructure/ticketing-metrics.js';

export interface AppOptions {
  config?: AppConfig;
  database?: PgPool;
  partnerRouter?: Router;
}

export function createApp(options: AppOptions = {}): express.Express {
  const config = options.config ?? loadConfig();
  const database = options.database ?? pool;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(createSessionMiddleware(database, config.sessionSecret, config.cookieSecure));

  if (options.partnerRouter) {
    app.use(
      '/api/partner',
      createPartnerApiKeyAuth(config.partnerApiKey),
      express.json({ limit: '32kb' }),
      options.partnerRouter,
    );
  } else {
    app.use('/api/partner', createPartnerRouter({ database, apiKey: config.partnerApiKey }));
  }
  app.use('/api/partner', (_request, response) => response.status(404).json({ error: 'not_found' }));

  app.use(
    express.urlencoded({
      extended: false,
      limit: '10kb',
      type: (request) => {
        const req = request as express.Request;
        return (
          !req.path.startsWith('/api/partner') &&
          (req.get('Content-Type')?.toLowerCase().startsWith('application/x-www-form-urlencoded') ?? false)
        );
      },
    }),
  );
  app.use(csrfProtection);

  const ticketingMetrics = new TicketingMetrics();
  const ticketingRepository = new TicketingRepository(database, ticketingMetrics);
  const ticketingService = new TicketingService(ticketingRepository, { metrics: ticketingMetrics });
  app.locals.ticketing = Object.freeze({ service: ticketingService, metrics: ticketingMetrics });
  app.use(createStorefrontRouter({ database, ticketingService }));

  app.get('/health', async (_req, res) => {
    try {
      await database.query('SELECT 1');
      res.status(200).json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  app.get('/', (_req, res) => {
    res.type('html').send(
      ejs.render(
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Catraca</title></head><body><main><h1>Catraca</h1><a href="/events">Browse events</a> <a href="/login">Log in</a> <a href="/signup">Create participant account</a></main></body></html>',
      ),
    );
  });

  const identity = createIdentityRouter(database, config.cookieSecure);
  app.use(identity);

  const { requireAuthenticated, requireOrganizer } = createAuthMiddleware(database);
  app.locals.auth = Object.freeze({ requireAuthenticated, requireOrganizer });
  app.locals.partnerApiKeyAuth = createPartnerApiKeyAuth(config.partnerApiKey);
  app.use('/organizer', createOrganizerRouter(database, { ticketingService }));
  app.use(createEventsRouter(database));

  const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    if (res.headersSent) return;
    const status =
      typeof error === 'object' && error !== null && 'status' in error && error.status === 400 ? 400 : 500;
    res.status(status).json({ error: status === 400 ? 'invalid_json' : 'internal_error' });
  };
  app.use(errorHandler);
  return app;
}