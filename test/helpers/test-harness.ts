import 'reflect-metadata';
import {
  CreateQueueCommand,
  DeleteMessageCommand,
  GetQueueAttributesCommand,
  GetQueueUrlCommand,
  Message,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { expect } from 'bun:test';
import { AppModule } from '../../src/app.module';
import { configureNestApp } from '../../src/main';
import mikroOrmConfig from '../../src/infrastructure/database/mikro-orm.config';

export interface TestAppContext {
  app: INestApplication;
  baseUrl: string;
  em: EntityManager;
  sqsClient: SQSClient;
  wagerQueueUrl: string;
  wagerDlqUrl: string;
  outboxQueueUrl: string;
}

export function createTestSqsClient(): SQSClient {
  return new SQSClient({
    region: process.env.AWS_REGION ?? 'us-east-1',
    endpoint: process.env.SQS_ENDPOINT ?? 'http://localhost:4566',
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? 'test',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? 'test',
    },
  });
}

export async function ensureMigrationsApplied(): Promise<void> {
  const orm = await MikroORM.init(mikroOrmConfig);
  try {
    await orm.getMigrator().up();
  } finally {
    await orm.close(true);
  }
}

export async function ensureFifoQueuesExist(sqsClient: SQSClient): Promise<{
  wagerQueueUrl: string;
  wagerDlqUrl: string;
  outboxQueueUrl: string;
}> {
  const ensureSingleQueue = async (
    queueName: string,
    extraAttributes?: Record<string, string>,
  ): Promise<string> => {
    try {
      const existing = await sqsClient.send(new GetQueueUrlCommand({ QueueName: queueName }));
      if (existing.QueueUrl) {
        return existing.QueueUrl;
      }
    } catch {
      // Queue does not exist yet; create below
    }

    const created = await sqsClient.send(
      new CreateQueueCommand({
        QueueName: queueName,
        Attributes: {
          FifoQueue: 'true',
          ContentBasedDeduplication: 'false',
          ...extraAttributes,
        },
      }),
    );
    return created.QueueUrl!;
  };

  const wagerDlqUrl = await ensureSingleQueue('wager-transactions-dlq.fifo');
  const dlqAttrs = await sqsClient.send(
    new GetQueueAttributesCommand({
      QueueUrl: wagerDlqUrl,
      AttributeNames: ['QueueArn'],
    }),
  );
  const dlqArn = dlqAttrs.Attributes?.QueueArn ?? 'arn:aws:sqs:us-east-1:000000000000:wager-transactions-dlq.fifo';

  const wagerQueueUrl = await ensureSingleQueue('wager-transactions.fifo', {
    RedrivePolicy: JSON.stringify({
      deadLetterTargetArn: dlqArn,
      maxReceiveCount: '3',
    }),
  });

  const outboxQueueUrl = await ensureSingleQueue('integration-events.fifo');

  return { wagerQueueUrl, wagerDlqUrl, outboxQueueUrl };
}

export async function truncateAllTables(em: EntityManager): Promise<void> {
  await em.getConnection().execute(`
    TRUNCATE TABLE
      "inbox_messages",
      "outbox_messages",
      "wallet_ledger_entries",
      "wager_transactions",
      "wallets"
    RESTART IDENTITY CASCADE;
  `);
}

export async function drainQueue(sqsClient: SQSClient, queueUrl: string): Promise<Message[]> {
  const collected: Message[] = [];
  for (let round = 0; round < 15; round++) {
    const res = await sqsClient.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 0,
        VisibilityTimeout: 5,
        MessageAttributeNames: ['All'],
      }),
    );
    const messages = res.Messages ?? [];
    if (messages.length === 0) {
      break;
    }
    for (const msg of messages) {
      collected.push(msg);
      if (msg.ReceiptHandle) {
        await sqsClient.send(
          new DeleteMessageCommand({
            QueueUrl: queueUrl,
            ReceiptHandle: msg.ReceiptHandle,
          }),
        );
      }
    }
  }
  return collected;
}

export async function bootTestNestApp(options?: {
  workersEnabled?: boolean;
}): Promise<TestAppContext> {
  process.env.NODE_ENV = 'test';
  process.env.WORKERS_ENABLED = options?.workersEnabled ? 'true' : 'false';

  const sqsClient = createTestSqsClient();
  const queues = await ensureFifoQueuesExist(sqsClient);
  process.env.SQS_WAGER_QUEUE_URL = queues.wagerQueueUrl;
  process.env.SQS_WAGER_DLQ_URL = queues.wagerDlqUrl;
  process.env.SQS_OUTBOX_QUEUE_URL = queues.outboxQueueUrl;

  await ensureMigrationsApplied();

  const app = await NestFactory.create(AppModule, { logger: false });
  configureNestApp(app);
  await app.listen(0, '127.0.0.1');

  const httpServer = app.getHttpServer() as { address: () => { port: number } };
  const port = httpServer.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const em = app.get(EntityManager);

  return {
    app,
    baseUrl,
    em,
    sqsClient,
    ...queues,
  };
}

/**
 * Mandatory invariant check required across all integration and concurrency tests:
 * wallet.balance == balance reconstructed from immutable ledger entries.
 */
export async function assertWalletReconciled(baseUrl: string, walletId: string): Promise<{
  storedBalance: { amount: string; currency: string };
  calculatedBalance: { amount: string; currency: string };
  checkedEntries: number;
}> {
  const response = await fetch(`${baseUrl}/wallets/${walletId}/reconciliation`, {
    method: 'POST',
  });
  expect(response.status).toBe(200);

  const body = (await response.json()) as {
    walletId: string;
    storedBalance: { amount: string; currency: string };
    calculatedBalance: { amount: string; currency: string };
    difference: { amount: string; currency: string };
    consistent: boolean;
    checkedEntries: number;
  };

  expect(body.walletId).toBe(walletId);
  expect(body.consistent).toBe(true);
  expect(body.difference.amount).toBe('0.00');
  expect(body.storedBalance).toEqual(body.calculatedBalance);

  return body;
}

export function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
