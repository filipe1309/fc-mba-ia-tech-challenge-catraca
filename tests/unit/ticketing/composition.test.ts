import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { TicketingMetrics } from '../../../src/modules/ticketing/infrastructure/ticketing-metrics.js';
import { TicketingService } from '../../../src/modules/ticketing/application/ticketing-service.js';

describe('F03 application composition', () => {
  it('exposes one shared ticketing service and metrics collector to feature consumers', () => {
    const app = createApp();
    const ticketing = app.locals.ticketing as { service: unknown; metrics: unknown };
    expect(ticketing.service).toBeInstanceOf(TicketingService);
    expect(ticketing.metrics).toBeInstanceOf(TicketingMetrics);
  });
});
