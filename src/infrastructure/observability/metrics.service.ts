import { Injectable } from '@nestjs/common';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

@Injectable()
export class MetricsService {
  public readonly registry: Registry;

  public readonly transactionsTotal: Counter<'kind' | 'status'>;
  public readonly duplicatesDetectedTotal: Counter<'source'>;
  public readonly retriesTotal: Counter<'worker'>;
  public readonly dlqMessagesTotal: Counter<'reason'>;
  public readonly lockConflictsTotal: Counter<'operation'>;
  public readonly outboxLagGauge: Gauge;
  public readonly transactionDurationSeconds: Histogram<'kind' | 'status'>;

  constructor() {
    this.registry = new Registry();
    collectDefaultMetrics({ register: this.registry });

    this.transactionsTotal = new Counter({
      name: 'wagering_transactions_total',
      help: 'Total number of wagering transactions processed by kind and status',
      labelNames: ['kind', 'status'],
      registers: [this.registry],
    });

    this.duplicatesDetectedTotal = new Counter({
      name: 'wagering_duplicates_detected_total',
      help: 'Total number of duplicate requests or messages detected',
      labelNames: ['source'],
      registers: [this.registry],
    });

    this.retriesTotal = new Counter({
      name: 'wagering_retries_total',
      help: 'Total number of retries across workers',
      labelNames: ['worker'],
      registers: [this.registry],
    });

    this.dlqMessagesTotal = new Counter({
      name: 'wagering_dlq_messages_total',
      help: 'Total number of messages sent to DLQ',
      labelNames: ['reason'],
      registers: [this.registry],
    });

    this.lockConflictsTotal = new Counter({
      name: 'wagering_lock_conflicts_total',
      help: 'Total number of concurrency/optimistic lock conflicts',
      labelNames: ['operation'],
      registers: [this.registry],
    });

    this.outboxLagGauge = new Gauge({
      name: 'wagering_outbox_pending_count',
      help: 'Current number of pending outbox messages',
      registers: [this.registry],
    });

    this.transactionDurationSeconds = new Histogram({
      name: 'wagering_transaction_duration_seconds',
      help: 'Latency of wagering transaction processing in seconds',
      labelNames: ['kind', 'status'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
      registers: [this.registry],
    });
  }

  async getMetrics(): Promise<string> {
    return this.registry.metrics();
  }
}
