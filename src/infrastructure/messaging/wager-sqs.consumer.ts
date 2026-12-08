import { Injectable, OnApplicationShutdown, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeleteMessageCommand, Message, ReceiveMessageCommand } from '@aws-sdk/client-sqs';
import { PinoLogger } from 'nestjs-pino';
import { ProcessWagerTransactionUseCase } from '@application/use-cases/process-wager-transaction.use-case';
import { WagerTransactionKind } from '@domain/entities/wager-transaction';
import { InvalidTransactionError } from '@domain/errors/domain.error';
import { MetricsService } from '@infrastructure/observability/metrics.service';
import { sha256Hex } from '@shared/canonical-hash';
import { SqsClientProvider } from './sqs.client';

export const SQS_WAGER_CONSUMER_NAME = 'wager-transactions-sqs';

export interface WagerRequestedEnvelope {
  messageId: string;
  type: string;
  occurredAt?: string;
  data: {
    providerId: string;
    externalTransactionId: string;
    idempotencyKey?: string;
    playerId: string;
    walletId: string;
    roundId: string;
    gameId: string;
    kind: string;
    money: {
      amount: string;
      currency: string;
    };
    referenceExternalTransactionId?: string;
  };
}

const ALLOWED_EXTERNAL_KINDS = new Set<string>([
  WagerTransactionKind.Bet,
  WagerTransactionKind.Win,
  WagerTransactionKind.Loss,
  WagerTransactionKind.Refund,
  WagerTransactionKind.Rollback,
]);

@Injectable()
export class WagerSqsConsumer implements OnModuleInit, OnModuleDestroy, OnApplicationShutdown {
  private readonly concurrency: number;
  private readonly visibilityTimeoutSeconds: number;
  private readonly maxReceiveCount: number;
  private readonly workersEnabled: boolean;

  private shuttingDown = false;
  private loopPromise: Promise<void> | null = null;

  constructor(
    private readonly sqsProvider: SqsClientProvider,
    private readonly processWagerUseCase: ProcessWagerTransactionUseCase,
    private readonly configService: ConfigService,
    private readonly metricsService: MetricsService,
    private readonly logger: PinoLogger,
  ) {
    this.concurrency = this.configService.get<number>('sqsConsumerConcurrency', 5);
    this.visibilityTimeoutSeconds = this.configService.get<number>(
      'sqsVisibilityTimeoutSeconds',
      30,
    );
    this.maxReceiveCount = Number.parseInt(process.env.SQS_MAX_RECEIVE_COUNT ?? '3', 10);
    this.workersEnabled = process.env.WORKERS_ENABLED !== 'false';
  }

  onModuleInit(): void {
    if (!this.workersEnabled) {
      return;
    }
    this.startPolling();
  }

  startPolling(): void {
    if (this.loopPromise) {
      return;
    }
    this.shuttingDown = false;
    this.loopPromise = this.pollLoop();
  }

  async onModuleDestroy(): Promise<void> {
    await this.stopPolling();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stopPolling();
  }

  async stopPolling(): Promise<void> {
    this.shuttingDown = true;
    if (this.loopPromise) {
      await this.loopPromise.catch(() => undefined);
      this.loopPromise = null;
    }
  }

  private async pollLoop(): Promise<void> {
    while (!this.shuttingDown) {
      try {
        await this.pollOnce();
      } catch (error) {
        if (this.shuttingDown) {
          break;
        }
        this.logger.error(
          { err: error instanceof Error ? error.message : String(error) },
          'SQS consumer poll error',
        );
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }

  async pollOnce(waitTimeSeconds: number = 2): Promise<number> {
    if (this.shuttingDown) {
      return 0;
    }

    const response = await this.sqsProvider.client.send(
      new ReceiveMessageCommand({
        QueueUrl: this.sqsProvider.wagerQueueUrl,
        MaxNumberOfMessages: Math.min(10, Math.max(1, this.concurrency)),
        WaitTimeSeconds: waitTimeSeconds,
        VisibilityTimeout: this.visibilityTimeoutSeconds,
        AttributeNames: ['All'],
        MessageSystemAttributeNames: ['ApproximateReceiveCount'],
      }),
    );

    const messages = response.Messages ?? [];
    if (messages.length === 0) {
      return 0;
    }

    await Promise.allSettled(messages.map((msg) => this.handleMessage(msg)));
    return messages.length;
  }

  private async handleMessage(sqsMessage: Message): Promise<void> {
    const receiptHandle = sqsMessage.ReceiptHandle;
    if (!receiptHandle) {
      return;
    }

    const rawBody = sqsMessage.Body ?? '';
    const receiveCount = Number.parseInt(
      sqsMessage.Attributes?.ApproximateReceiveCount ?? '1',
      10,
    );

    try {
      const envelope = this.parseAndValidateEnvelope(rawBody, sqsMessage.MessageId);
      const { data } = envelope;
      const idempotencyKey =
        data.idempotencyKey?.trim() ||
        `${data.providerId.trim()}:${data.externalTransactionId.trim()}`;

      await this.processWagerUseCase.execute({
        idempotencyKey,
        providerId: data.providerId,
        externalTransactionId: data.externalTransactionId,
        playerId: data.playerId,
        walletId: data.walletId,
        roundId: data.roundId,
        gameId: data.gameId,
        kind: data.kind.toUpperCase() as WagerTransactionKind,
        money: data.money,
        referenceExternalTransactionId: data.referenceExternalTransactionId,
        correlationId: envelope.messageId,
        inbox: {
          consumerName: SQS_WAGER_CONSUMER_NAME,
          messageId: envelope.messageId,
          messagePayloadHash: sha256Hex(rawBody),
        },
      });

      // ACK strictly after PostgreSQL commit
      await this.sqsProvider.client.send(
        new DeleteMessageCommand({
          QueueUrl: this.sqsProvider.wagerQueueUrl,
          ReceiptHandle: receiptHandle,
        }),
      );
    } catch (error) {
      this.metricsService.retriesTotal.inc({ worker: 'sqs_consumer' });
      if (receiveCount >= this.maxReceiveCount) {
        this.metricsService.dlqMessagesTotal.inc({ reason: 'processing_failed' });
      }

      this.logger.warn(
        {
          messageId: sqsMessage.MessageId,
          receiveCount,
          err: error instanceof Error ? error.message : String(error),
        },
        'Failed to process SQS message; leaving unacknowledged for SQS retry / RedrivePolicy DLQ',
      );
    }
  }

  private parseAndValidateEnvelope(
    rawBody: string,
    fallbackMessageId?: string,
  ): WagerRequestedEnvelope {
    if (!rawBody || rawBody.trim().length === 0) {
      throw new InvalidTransactionError('Empty SQS message body');
    }

    const parsed = JSON.parse(rawBody) as Partial<WagerRequestedEnvelope>;
    const messageId = (parsed.messageId ?? fallbackMessageId ?? '').trim();
    if (!messageId || parsed.type !== 'WagerTransactionRequested' || !parsed.data) {
      throw new InvalidTransactionError('Invalid WagerTransactionRequested SQS envelope');
    }

    const { data } = parsed;
    const normalizedKind = (data.kind ?? '').trim().toUpperCase();
    if (!ALLOWED_EXTERNAL_KINDS.has(normalizedKind)) {
      throw new InvalidTransactionError(`Unsupported transaction kind: "${String(data.kind)}"`);
    }

    return {
      messageId,
      type: parsed.type,
      occurredAt: parsed.occurredAt,
      data: {
        ...data,
        kind: normalizedKind,
      },
    };
  }
}
