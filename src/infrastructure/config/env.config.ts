export interface AppConfig {
  nodeEnv: string;
  port: number;
  databaseUrl: string;
  awsRegion: string;
  awsAccessKeyId: string;
  awsSecretAccessKey: string;
  sqsEndpoint: string;
  sqsWagerQueueUrl: string;
  sqsWagerDlqUrl: string;
  sqsOutboxQueueUrl: string;
  outboxPollIntervalMs: number;
  outboxBatchSize: number;
  pendingRefPollIntervalMs: number;
  pendingRefMaxAttempts: number;
  sqsConsumerConcurrency: number;
  sqsVisibilityTimeoutSeconds: number;
}

export function loadAppConfig(): AppConfig {
  return {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    port: Number.parseInt(process.env.PORT ?? '3000', 10),
    databaseUrl:
      process.env.DATABASE_URL ??
      'postgresql://wagering:wagering_password@localhost:5432/wagering_db',
    awsRegion: process.env.AWS_REGION ?? 'us-east-1',
    awsAccessKeyId: process.env.AWS_ACCESS_KEY_ID ?? 'test',
    awsSecretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? 'test',
    sqsEndpoint: process.env.SQS_ENDPOINT ?? 'http://localhost:4566',
    sqsWagerQueueUrl:
      process.env.SQS_WAGER_QUEUE_URL ??
      'http://localhost:4566/000000000000/wager-transactions.fifo',
    sqsWagerDlqUrl:
      process.env.SQS_WAGER_DLQ_URL ??
      'http://localhost:4566/000000000000/wager-transactions-dlq.fifo',
    sqsOutboxQueueUrl:
      process.env.SQS_OUTBOX_QUEUE_URL ??
      'http://localhost:4566/000000000000/integration-events.fifo',
    outboxPollIntervalMs: Number.parseInt(process.env.OUTBOX_POLL_INTERVAL_MS ?? '500', 10),
    outboxBatchSize: Number.parseInt(process.env.OUTBOX_BATCH_SIZE ?? '20', 10),
    pendingRefPollIntervalMs: Number.parseInt(
      process.env.PENDING_REF_POLL_INTERVAL_MS ?? '2000',
      10,
    ),
    pendingRefMaxAttempts: Number.parseInt(process.env.PENDING_REF_MAX_ATTEMPTS ?? '10', 10),
    sqsConsumerConcurrency: Number.parseInt(process.env.SQS_CONSUMER_CONCURRENCY ?? '5', 10),
    sqsVisibilityTimeoutSeconds: Number.parseInt(
      process.env.SQS_VISIBILITY_TIMEOUT_SECONDS ?? '30',
      10,
    ),
  };
}
