import {
  BeforeApplicationShutdown,
  Injectable,
  OnApplicationShutdown,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SendMessageCommand } from '@aws-sdk/client-sqs';
import { EntityManager } from '@mikro-orm/postgresql';
import { PinoLogger } from 'nestjs-pino';
import { OutboxMessage } from '@domain/entities/outbox-message';
import { SqsClientProvider } from '@infrastructure/messaging/sqs.client';
import { MetricsService } from '@infrastructure/observability/metrics.service';

interface RawOutboxRow {
  id: string;
  aggregate_id: string;
  event_type: string;
  payload: Record<string, unknown> | string;
  occurred_at: Date | string;
  attempts: number;
  next_attempt_at: Date | string | null;
  published_at: Date | string | null;
}

@Injectable()
export class OutboxPublisherWorker
  implements OnModuleInit, BeforeApplicationShutdown, OnModuleDestroy, OnApplicationShutdown
{
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly workersEnabled: boolean;
  private timer?: ReturnType<typeof setTimeout>;
  private shuttingDown = false;
  private activeCyclePromise: Promise<number> | null = null;

  constructor(
    private readonly em: EntityManager,
    private readonly sqsProvider: SqsClientProvider,
    private readonly configService: ConfigService,
    private readonly metricsService: MetricsService,
    private readonly logger: PinoLogger,
  ) {
    this.pollIntervalMs = this.configService.get<number>('outboxPollIntervalMs', 500);
    this.batchSize = this.configService.get<number>('outboxBatchSize', 20);
    this.workersEnabled = process.env.WORKERS_ENABLED !== 'false';
  }

  onModuleInit(): void {
    if (!this.workersEnabled) {
      return;
    }
    this.scheduleNextTick(this.pollIntervalMs);
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.stopWorker();
  }

  async onModuleDestroy(): Promise<void> {
    await this.stopWorker();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stopWorker();
  }

  private async stopWorker(): Promise<void> {
    this.shuttingDown = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.activeCyclePromise) {
      await this.activeCyclePromise.catch(() => undefined);
    }
  }

  private scheduleNextTick(delayMs: number): void {
    if (this.shuttingDown) {
      return;
    }
    this.timer = setTimeout(() => {
      void this.tick();
    }, delayMs);
  }

  private async tick(): Promise<void> {
    if (this.shuttingDown) {
      return;
    }

    let publishedCount = 0;
    try {
      this.activeCyclePromise = this.publishPendingBatch();
      publishedCount = await this.activeCyclePromise;
      await this.refreshLagMetrics();
    } catch (error) {
      this.logger.error(
        { err: error instanceof Error ? error.message : String(error) },
        'Outbox publisher polling cycle failed',
      );
    } finally {
      this.activeCyclePromise = null;
    }

    const nextDelay = publishedCount >= this.batchSize ? 25 : this.pollIntervalMs;
    this.scheduleNextTick(nextDelay);
  }

  /**
   * Claims a batch of due unpublished outbox rows using PostgreSQL FOR UPDATE SKIP LOCKED
   * so multiple concurrent publisher workers across replicas never block one another or
   * double-claim an in-flight batch.
   */
  async publishPendingBatch(customBatchSize?: number): Promise<number> {
    const limit = customBatchSize ?? this.batchSize;
    const forked = this.em.fork({ clear: true });
    let published = 0;

    await forked.transactional(async (txEm) => {
      const now = new Date();
      const txCtx = txEm.getTransactionContext();
      const rows = await txEm.getConnection().execute<RawOutboxRow[]>(
        `SELECT "id", "aggregate_id", "event_type", "payload", "occurred_at",
                "attempts", "next_attempt_at", "published_at"
         FROM "outbox_messages"
         WHERE "published_at" IS NULL
           AND ("next_attempt_at" IS NULL OR "next_attempt_at" <= ?)
         ORDER BY "occurred_at" ASC
         LIMIT ?
         FOR UPDATE SKIP LOCKED`,
        [now.toISOString(), limit],
        'all',
        txCtx,
      );

      if (rows.length === 0) {
        return;
      }

      const isFifo = this.sqsProvider.outboxQueueUrl.endsWith('.fifo');

      for (const row of rows) {
        const parsedPayload: Record<string, unknown> =
          typeof row.payload === 'string'
            ? (JSON.parse(row.payload) as Record<string, unknown>)
            : row.payload;

        const outboxMsg = OutboxMessage.rehydrate({
          id: row.id,
          aggregateId: row.aggregate_id,
          eventType: row.event_type,
          payload: parsedPayload,
          occurredAt: row.occurred_at instanceof Date ? row.occurred_at : new Date(row.occurred_at),
          attempts: Number(row.attempts),
          nextAttemptAt: row.next_attempt_at ? new Date(row.next_attempt_at) : undefined,
          publishedAt: row.published_at ? new Date(row.published_at) : undefined,
        });

        try {
          await this.sqsProvider.client.send(
            new SendMessageCommand({
              QueueUrl: this.sqsProvider.outboxQueueUrl,
              MessageBody: JSON.stringify(outboxMsg.payload),
              ...(isFifo
                ? {
                    MessageGroupId: outboxMsg.aggregateId,
                    MessageDeduplicationId: outboxMsg.id,
                  }
                : {}),
              MessageAttributes: {
                eventType: {
                  DataType: 'String',
                  StringValue: outboxMsg.eventType,
                },
                correlationId: {
                  DataType: 'String',
                  StringValue: String(parsedPayload.correlationId ?? outboxMsg.id),
                },
              },
            }),
            { abortSignal: AbortSignal.timeout(5_000) },
          );

          const publishedAt = new Date();
          outboxMsg.markPublished(publishedAt);

          await txEm.getConnection().execute(
            `UPDATE "outbox_messages"
             SET "published_at" = ?, "next_attempt_at" = NULL
             WHERE "id" = ?`,
            [publishedAt.toISOString(), outboxMsg.id],
            'run',
            txCtx,
          );

          published += 1;
        } catch (error) {
          const retryNow = new Date();
          outboxMsg.scheduleRetry(retryNow);
          this.metricsService.retriesTotal.inc({ worker: 'outbox_publisher' });

          await txEm.getConnection().execute(
            `UPDATE "outbox_messages"
             SET "attempts" = ?, "next_attempt_at" = ?
             WHERE "id" = ?`,
            [
              outboxMsg.attempts,
              outboxMsg.nextAttemptAt ? outboxMsg.nextAttemptAt.toISOString() : null,
              outboxMsg.id,
            ],
            'run',
            txCtx,
          );

          this.logger.warn(
            {
              eventId: outboxMsg.id,
              aggregateId: outboxMsg.aggregateId,
              eventType: outboxMsg.eventType,
              attempts: outboxMsg.attempts,
              err: error instanceof Error ? error.message : String(error),
            },
            'Failed to publish outbox event to SQS; scheduled exponential backoff retry',
          );
        }
      }
    });

    return published;
  }

  async refreshLagMetrics(): Promise<void> {
    const forked = this.em.fork({ clear: true });
    const rows = await forked.getConnection().execute<{ pending_count: number }[]>(
      `SELECT COUNT(*)::int AS "pending_count"
       FROM "outbox_messages"
       WHERE "published_at" IS NULL`,
      [],
      'all',
    );

    const pendingCount = Number(rows[0]?.pending_count ?? 0);
    this.metricsService.outboxLagGauge.set(pendingCount);
  }
}
