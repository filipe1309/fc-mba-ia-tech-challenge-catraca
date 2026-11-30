export type TicketingMetricType = 'counter' | 'histogram' | 'gauge';
export type TicketingMetricLabels = Readonly<Record<string, string>>;
export type TicketingMetricOperation = 'purchase' | 'edit' | 'cancel' | 'check_in' | 'payment_settlement';

export interface TicketingMetricDefinition {
  readonly name: string;
  readonly type: TicketingMetricType;
  readonly labels: readonly string[];
}

export interface TicketingMetricSnapshot {
  readonly name: string;
  readonly type: TicketingMetricType;
  readonly labels: TicketingMetricLabels;
  readonly value?: number;
  readonly count?: number;
  readonly sum?: number;
  readonly buckets?: Readonly<Record<string, number>>;
}

const HISTOGRAM_BOUNDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.5, 1, 2.5, 5, 10, 40, Number.POSITIVE_INFINITY] as const;
const LABEL_VALUES: Readonly<Record<string, readonly string[]>> = {
  channel: ['storefront', 'partner'],
  outcome: ['accepted', 'invalid', 'event_unavailable', 'sold_out', 'failed', 'approved', 'declined'],
  operation: ['purchase', 'edit', 'cancel', 'check_in', 'payment_settlement'],
  from: ['pending', 'confirmed', 'declined', 'cancelled', 'refunded'],
  to: ['pending', 'confirmed', 'declined', 'cancelled', 'refunded'],
  reason: [
    'event_cancelled',
    'ticket_not_pending',
    'job_terminal',
    'not_due',
    'invalid_purchase',
    'event_not_available',
    'sold_out',
    'capacity_below_occupancy',
    'event_not_editable',
    'approved',
    'declined',
  ],
};

const metricDefinitions = [
  { name: 'ticket_purchase_total', type: 'counter', labels: ['channel', 'outcome'] },
  { name: 'ticket_purchase_duration_seconds', type: 'histogram', labels: ['operation'] },
  { name: 'event_lock_wait_seconds', type: 'histogram', labels: ['operation'] },
  { name: 'ticket_state_transition_total', type: 'counter', labels: ['from', 'to', 'reason'] },
  { name: 'payment_job_pending', type: 'gauge', labels: [] },
  { name: 'payment_job_lateness_seconds', type: 'histogram', labels: ['operation'] },
  { name: 'payment_job_stale_candidate_total', type: 'counter', labels: ['reason'] },
  { name: 'payment_worker_recovery_total', type: 'counter', labels: [] },
  { name: 'event_cancel_duration_seconds', type: 'histogram', labels: ['operation'] },
  { name: 'ticket_occupancy_limit_violation_total', type: 'counter', labels: ['operation'] },
] as const satisfies readonly TicketingMetricDefinition[];

interface MetricState {
  readonly definition: TicketingMetricDefinition;
  readonly labels: TicketingMetricLabels;
  value: number;
  count: number;
  sum: number;
  readonly buckets: number[];
}

export class TicketingMetrics {
  static readonly definitions = metricDefinitions;
  private readonly states = new Map<string, MetricState>();

  increment(name: string, labels: TicketingMetricLabels = {}, amount = 1): void {
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('invalid_metric_amount');
    const state = this.getState(name, 'counter', labels);
    state.value += amount;
  }

  observe(name: string, value: number, labels: TicketingMetricLabels = {}): void {
    if (!Number.isFinite(value) || value < 0) throw new Error('invalid_metric_observation');
    const state = this.getState(name, 'histogram', labels);
    state.count += 1;
    state.sum += value;
    HISTOGRAM_BOUNDS.forEach((bound, index) => {
      if (value <= bound) state.buckets[index] = (state.buckets[index] ?? 0) + 1;
    });
  }

  setGauge(name: string, value: number, labels: TicketingMetricLabels = {}): void {
    if (!Number.isFinite(value) || value < 0) throw new Error('invalid_metric_value');
    this.getState(name, 'gauge', labels).value = value;
  }

  snapshot(): readonly TicketingMetricSnapshot[] {
    return [...this.states.values()].map((state) => Object.freeze({
      name: state.definition.name,
      type: state.definition.type,
      labels: Object.freeze({ ...state.labels }),
      ...(state.definition.type === 'histogram'
        ? {
            count: state.count,
            sum: state.sum,
            buckets: Object.freeze(Object.fromEntries(
              HISTOGRAM_BOUNDS.map((bound, index) => [Number.isFinite(bound) ? String(bound) : '+Inf', state.buckets[index] ?? 0]),
            )),
          }
        : { value: state.value }),
    }));
  }

  private getState(name: string, type: TicketingMetricType, labels: TicketingMetricLabels): MetricState {
    const definition = metricDefinitions.find((metric) => metric.name === name);
    if (!definition || definition.type !== type) throw new Error('unknown_metric');
    const allowedLabels: readonly string[] = definition.labels;
    const entries = Object.entries(labels).sort(([left], [right]) => left.localeCompare(right));
    for (const [label, value] of entries) {
      if (!allowedLabels.includes(label) || !LABEL_VALUES[label]?.includes(value)) {
        throw new Error('invalid_metric_label');
      }
    }
    const key = `${name}:${entries.map(([label, value]) => `${label}=${value}`).join(',')}`;
    const existing = this.states.get(key);
    if (existing) return existing;
    const state: MetricState = {
      definition,
      labels: Object.freeze(Object.fromEntries(entries)),
      value: 0,
      count: 0,
      sum: 0,
      buckets: HISTOGRAM_BOUNDS.map(() => 0),
    };
    this.states.set(key, state);
    return state;
  }
}
