import { describe, expect, it } from 'vitest';
import { TicketingMetrics } from '../../../src/modules/ticketing/infrastructure/ticketing-metrics.js';

describe('ticketing metrics', () => {
  it('records counters, histogram observations, and gauges with bounded labels', () => {
    const metrics = new TicketingMetrics();
    metrics.increment('ticket_purchase_total', { channel: 'partner', outcome: 'accepted' });
    metrics.observe('ticket_purchase_duration_seconds', 0.025, { operation: 'purchase' });
    metrics.setGauge('payment_job_pending', 3);

    expect(metrics.snapshot()).toEqual([
      expect.objectContaining({ name: 'ticket_purchase_total', type: 'counter', value: 1 }),
      expect.objectContaining({ name: 'ticket_purchase_duration_seconds', type: 'histogram', count: 1, sum: 0.025 }),
      expect.objectContaining({ name: 'payment_job_pending', type: 'gauge', value: 3 }),
    ]);
  });

  it('rejects unknown metric labels and never accepts card or identity labels', () => {
    const metrics = new TicketingMetrics();
    expect(() => metrics.increment('ticket_purchase_total', { cardNumber: '1111111111110001' })).toThrow();
    expect(() => metrics.increment('ticket_purchase_total', { ticketId: '00000000-0000-4000-8000-000000000001' })).toThrow();
    expect(() => metrics.increment('ticket_purchase_total', { outcome: 'buyer@example.test' })).toThrow();
    expect(metrics.snapshot()).toEqual([]);
  });

  it('exposes every required F03 metric definition', () => {
    expect(TicketingMetrics.definitions.map((definition) => definition.name)).toEqual([
      'ticket_purchase_total',
      'ticket_purchase_duration_seconds',
      'event_lock_wait_seconds',
      'ticket_state_transition_total',
      'payment_job_pending',
      'payment_job_lateness_seconds',
      'payment_job_stale_candidate_total',
      'payment_worker_recovery_total',
      'event_cancel_duration_seconds',
      'ticket_occupancy_limit_violation_total',
    ]);
  });
});
