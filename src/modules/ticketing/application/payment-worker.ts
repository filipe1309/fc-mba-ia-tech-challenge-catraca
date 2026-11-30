import type { TicketingRepositoryPort } from '../infrastructure/ticketing-repository.js';
import type { PaymentCandidate } from '../infrastructure/ticketing-repository.js';
import type { TicketingMetrics } from '../infrastructure/ticketing-metrics.js';

function safeCandidateFailureCode(error: unknown): string {
  if (!error || typeof error !== 'object') return 'unknown';
  if ('code' in error && typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)) {
    return `postgres_${error.code.toLowerCase()}`;
  }
  if (error instanceof Error && /^[a-z][a-z0-9_]{0,63}$/.test(error.message)) return error.message;
  return 'unknown';
}

export interface PaymentWorkerOptions {
  readonly pollIntervalMs?: number;
  readonly batchSize?: number;
  readonly eventIdFilter?: string;
  readonly metrics?: TicketingMetrics;
  readonly beforeProcessCandidate?: (candidate: PaymentCandidate) => Promise<void>;
}

export class PaymentWorker {
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly eventIdFilter?: string;
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private currentPoll: Promise<void> | undefined;
  private readonly metrics?: TicketingMetrics;
  private readonly beforeProcessCandidate?: (candidate: PaymentCandidate) => Promise<void>;
  private recoveryPollPending = false;

  constructor(
    private readonly repository: TicketingRepositoryPort,
    options: PaymentWorkerOptions = {},
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? 100;
    this.batchSize = options.batchSize ?? 100;
    this.eventIdFilter = options.eventIdFilter;
    this.metrics = options.metrics;
    this.beforeProcessCandidate = options.beforeProcessCandidate;
  }

  async processDueJobs(eventIdFilter?: string): Promise<number> {
    const listedCandidates = await this.repository.listDuePaymentJobs(this.batchSize);
    const candidates = eventIdFilter
      ? listedCandidates.filter((candidate) => candidate.eventId === eventIdFilter)
      : listedCandidates;
    let processed = 0;
    for (const candidate of candidates) {
      try {
        await this.beforeProcessCandidate?.(candidate);
        if (await this.processCandidate(candidate)) processed += 1;
      } catch (error) {
        console.error('Payment worker candidate failed; it will be retried on a later poll.', {
          errorCode: safeCandidateFailureCode(error),
        });
      }
    }
    await this.refreshPendingJobGauge();
    return processed;
  }

  start(): void {
    if (this.timer) return;
    this.recoveryPollPending = true;
    this.timer = setInterval(() => this.schedulePoll(), this.pollIntervalMs);
    this.schedulePoll();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.currentPoll;
  }

  private async processCandidate(candidate: { readonly jobId: string; readonly ticketId: string; readonly eventId: string }): Promise<boolean> {
    const result = await this.repository.transaction(async (client) => {
      // All settlement transactions lock event, then ticket, then job.
      const event = await this.repository.findEventForUpdate(client, candidate.eventId, 'payment_settlement');
      if (!event) throw new Error('payment_job_event_missing');
      const ticket = await this.repository.findTicketForUpdate(client, candidate.ticketId);
      if (!ticket) throw new Error('payment_job_ticket_missing');
      const job = await this.repository.findPaymentJobForUpdate(client, candidate.jobId);
      if (!job) throw new Error('payment_job_missing');
      if (ticket.eventId !== event.id || job.ticketId !== ticket.id) {
        throw new Error('payment_job_relationship_invalid');
      }
      if (job.state !== 'pending') {
        this.metrics?.increment('payment_job_stale_candidate_total', { reason: 'job_terminal' });
        return { processed: false, ticketTransition: null };
      }
      if (!(await this.repository.isPaymentJobDue(client, job.id))) {
        this.metrics?.increment('payment_job_stale_candidate_total', { reason: 'not_due' });
        return { processed: false, ticketTransition: null };
      }
      this.metrics?.observe('payment_job_lateness_seconds', await this.repository.getPaymentJobLatenessSeconds(client, job.id), { operation: 'payment_settlement' });

      if (event.status === 'cancelled') {
        this.metrics?.increment('payment_job_stale_candidate_total', { reason: 'event_cancelled' });
        return {
          processed: await this.repository.cancelPaymentJob(client, job.id, 'event_cancelled'),
          ticketTransition: null,
        };
      }
      if (ticket.status !== 'pending') {
        this.metrics?.increment('payment_job_stale_candidate_total', { reason: 'ticket_not_pending' });
        return {
          processed: await this.repository.cancelPaymentJob(client, job.id, 'ticket_not_pending'),
          ticketTransition: null,
        };
      }
      if (event.status !== 'published') throw new Error('payment_job_event_not_published');

      const nextStatus = job.outcome === 'approved' ? 'confirmed' : 'declined';
      if (!(await this.repository.updateTicketStatus(client, ticket.id, 'pending', nextStatus))) {
        throw new Error('payment_job_ticket_transition_failed');
      }
      if (!(await this.repository.completePaymentJob(client, job.id))) {
        throw new Error('payment_job_completion_failed');
      }
      return {
        processed: true,
        ticketTransition: { from: 'pending' as const, to: nextStatus, reason: job.outcome },
      };
    });
    if (result.ticketTransition) {
      this.metrics?.increment('ticket_state_transition_total', result.ticketTransition);
    }
    return result.processed;
  }

  private schedulePoll(): void {
    if (this.running) return;
    this.running = true;
    const isRecoveryPoll = this.recoveryPollPending;
    this.recoveryPollPending = false;
    this.currentPoll = this.processDueJobs(this.eventIdFilter)
      .then((processed) => {
        if (isRecoveryPoll && processed > 0) {
          this.metrics?.increment('payment_worker_recovery_total', {}, processed);
        }
      })
      .catch(() => {
        console.error('Payment worker poll failed.');
      })
      .finally(() => {
        this.running = false;
        this.currentPoll = undefined;
      });
  }

  private async refreshPendingJobGauge(): Promise<void> {
    if (!this.metrics) return;
    try {
      this.metrics.setGauge('payment_job_pending', await this.repository.getPendingPaymentJobCount());
    } catch {
      return;
    }
  }
}
