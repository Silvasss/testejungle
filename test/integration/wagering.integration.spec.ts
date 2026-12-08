import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { SendMessageCommand } from '@aws-sdk/client-sqs';
import { v7 as uuidv7 } from 'uuid';
import {
  WAGERING_UNIT_OF_WORK,
  type WageringUnitOfWorkPort,
} from '@application/ports/wagering-unit-of-work.port';
import { ReprocessPendingReferencesUseCase } from '@application/use-cases/reprocess-pending-references.use-case';
import { InboxMessage } from '@domain/entities/inbox-message';
import { Wallet } from '@domain/entities/wallet';
import { FailureCode } from '@domain/errors/domain.error';
import { Money } from '@domain/value-objects/money';
import { WagerSqsConsumer } from '@infrastructure/messaging/wager-sqs.consumer';
import { OutboxPublisherWorker } from '@infrastructure/workers/outbox-publisher.worker';
import {
  assertWalletReconciled,
  bootTestNestApp,
  drainQueue,
  TestAppContext,
  truncateAllTables,
} from '../helpers/test-harness';

describe('Integration Tests — PostgreSQL, MiniStack SQS, Inbox/Outbox & HTTP API', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    process.env.PENDING_REF_BASE_DELAY_MS = '10';
    process.env.PENDING_REF_MAX_ATTEMPTS = '3';
    process.env.SQS_MAX_RECEIVE_COUNT = '3';
    process.env.SQS_VISIBILITY_TIMEOUT_SECONDS = '2';
    ctx = await bootTestNestApp({ workersEnabled: false });
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.em);
    await drainQueue(ctx.sqsClient, ctx.wagerQueueUrl);
    await drainQueue(ctx.sqsClient, ctx.wagerDlqUrl);
    await drainQueue(ctx.sqsClient, ctx.outboxQueueUrl);
  });

  afterAll(async () => {
    if (ctx?.app) {
      await ctx.app.close();
    }
  });

  it('enforces PostgreSQL non-negativity and uniqueness constraints at the schema level', async () => {
    const createRes = await fetch(`${ctx.baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId: 'player-db-check',
        initialBalance: { amount: '100.00', currency: 'BRL' },
      }),
    });
    expect(createRes.status).toBe(201);
    const wallet = (await createRes.json()) as { id: string };

    const conn = ctx.em.getConnection();

    // Negative wallet balance rejected by CHECK constraint
    await expect(
      conn.execute(`UPDATE "wallets" SET "balance" = -0.01 WHERE "id" = ?`, [wallet.id]),
    ).rejects.toThrow();

    // Duplicate (player_id, currency) rejected by UNIQUE constraint
    await expect(
      conn.execute(
        `INSERT INTO "wallets" ("id", "player_id", "currency", "balance", "version", "created_at", "updated_at")
         VALUES (?, 'player-db-check', 'BRL', 50.00, 1, NOW(), NOW())`,
        [uuidv7()],
      ),
    ).rejects.toThrow();

    await assertWalletReconciled(ctx.baseUrl, wallet.id);
  });

  it('executes complete wagering HTTP lifecycle, replays, conflicts, cursor pagination, health & metrics', async () => {
    const liveRes = await fetch(`${ctx.baseUrl}/health/live`);
    expect(liveRes.status).toBe(200);
    const readyRes = await fetch(`${ctx.baseUrl}/health/ready`);
    expect(readyRes.status).toBe(200);

    const playerId = uuidv7();
    const walletRes = await fetch(`${ctx.baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId,
        initialBalance: { amount: '1000.00', currency: 'BRL' },
      }),
    });
    expect(walletRes.status).toBe(201);
    const wallet = (await walletRes.json()) as {
      id: string;
      balance: { amount: string; currency: string };
      version: number;
    };
    expect(wallet.version).toBe(1);

    // Duplicate wallet -> 409 Conflict
    const dupWalletRes = await fetch(`${ctx.baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId,
        initialBalance: { amount: '50.00', currency: 'BRL' },
      }),
    });
    expect(dupWalletRes.status).toBe(409);

    // 1. BET 250.00 BRL -> 750.00 BRL
    const betPayload = {
      providerId: 'provider-a',
      externalTransactionId: 'bet-1',
      playerId,
      walletId: wallet.id,
      roundId: 'round-1',
      gameId: 'fortune-chimp',
      kind: 'BET',
      money: { amount: '250.00', currency: 'BRL' },
    };

    const betRes = await fetch(`${ctx.baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'provider-a:bet-1',
      },
      body: JSON.stringify(betPayload),
    });
    expect(betRes.status).toBe(200);
    const betBody = (await betRes.json()) as {
      transactionId: string;
      status: string;
      balance: { amount: string; currency: string };
      idempotentReplay: boolean;
    };
    expect(betBody.balance.amount).toBe('750.00');
    expect(betBody.idempotentReplay).toBe(false);

    // 2. WIN 500.00 BRL -> 1250.00 BRL
    const winRes = await fetch(`${ctx.baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'provider-a:win-1',
      },
      body: JSON.stringify({
        providerId: 'provider-a',
        externalTransactionId: 'win-1',
        playerId,
        walletId: wallet.id,
        roundId: 'round-1',
        gameId: 'fortune-chimp',
        kind: 'WIN',
        money: { amount: '500.00', currency: 'BRL' },
      }),
    });
    expect(winRes.status).toBe(200);

    // 3. Idempotent replay of bet-1 -> idempotentReplay: true without duplicating debit
    const replayRes = await fetch(`${ctx.baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'provider-a:bet-1',
      },
      body: JSON.stringify(betPayload),
    });
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as {
      transactionId: string;
      idempotentReplay: boolean;
    };
    expect(replayBody.transactionId).toBe(betBody.transactionId);
    expect(replayBody.idempotentReplay).toBe(true);

    // 4. Same Idempotency-Key with divergent payload -> 409 Conflict
    const conflictRes = await fetch(`${ctx.baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'provider-a:bet-1',
      },
      body: JSON.stringify({
        ...betPayload,
        money: { amount: '300.00', currency: 'BRL' },
      }),
    });
    expect(conflictRes.status).toBe(409);

    // 5. LOSS -> Processed, zero balance change, zero ledger entry
    const lossRes = await fetch(`${ctx.baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'provider-a:loss-1',
      },
      body: JSON.stringify({
        providerId: 'provider-a',
        externalTransactionId: 'loss-1',
        playerId,
        walletId: wallet.id,
        roundId: 'round-2',
        gameId: 'fortune-chimp',
        kind: 'LOSS',
        money: { amount: '0.00', currency: 'BRL' },
      }),
    });
    expect(lossRes.status).toBe(200);

    // 6. BET 1100.00 BRL -> balance becomes 150.00 BRL
    await fetch(`${ctx.baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'provider-a:bet-2',
      },
      body: JSON.stringify({
        providerId: 'provider-a',
        externalTransactionId: 'bet-2',
        playerId,
        walletId: wallet.id,
        roundId: 'round-3',
        gameId: 'fortune-chimp',
        kind: 'BET',
        money: { amount: '1100.00', currency: 'BRL' },
      }),
    });

    // 7. ROLLBACK of win-1 (500.00 BRL) when balance is 150.00 BRL -> 422 rejected
    const negReversalRes = await fetch(`${ctx.baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'provider-a:rollback-win-1',
      },
      body: JSON.stringify({
        providerId: 'provider-a',
        externalTransactionId: 'rollback-win-1',
        playerId,
        walletId: wallet.id,
        roundId: 'round-1',
        gameId: 'fortune-chimp',
        kind: 'ROLLBACK',
        money: { amount: '500.00', currency: 'BRL' },
        referenceExternalTransactionId: 'win-1',
      }),
    });
    expect(negReversalRes.status).toBe(422);

    // 8. REFUND of bet-2 (1100.00 BRL) -> succeeds once; duplicate REFUND -> 422 REFERENCE_ALREADY_REVERSED
    const refundRes = await fetch(`${ctx.baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'provider-a:refund-bet-2',
      },
      body: JSON.stringify({
        providerId: 'provider-a',
        externalTransactionId: 'refund-bet-2',
        playerId,
        walletId: wallet.id,
        roundId: 'round-3',
        gameId: 'fortune-chimp',
        kind: 'REFUND',
        money: { amount: '1100.00', currency: 'BRL' },
        referenceExternalTransactionId: 'bet-2',
      }),
    });
    expect(refundRes.status).toBe(200);

    const dupRefundRes = await fetch(`${ctx.baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'provider-a:refund-bet-2-dup',
      },
      body: JSON.stringify({
        providerId: 'provider-a',
        externalTransactionId: 'refund-bet-2-dup',
        playerId,
        walletId: wallet.id,
        roundId: 'round-3',
        gameId: 'fortune-chimp',
        kind: 'REFUND',
        money: { amount: '1100.00', currency: 'BRL' },
        referenceExternalTransactionId: 'bet-2',
      }),
    });
    expect(dupRefundRes.status).toBe(422);
    expect(((await dupRefundRes.json()) as { failureCode: string }).failureCode).toBe(
      FailureCode.ReferenceAlreadyReversed,
    );

    // 9. Cursor pagination over ledger
    const collectedIds: string[] = [];
    let cursor: string | null = null;
    do {
      const url = new URL(`${ctx.baseUrl}/wallets/${wallet.id}/ledger`);
      url.searchParams.set('limit', '2');
      if (cursor) {
        url.searchParams.set('cursor', cursor);
      }
      const pageRes = await fetch(url);
      expect(pageRes.status).toBe(200);
      const page = (await pageRes.json()) as {
        items: Array<{ id: string }>;
        nextCursor: string | null;
      };
      for (const item of page.items) {
        collectedIds.push(item.id);
      }
      cursor = page.nextCursor;
    } while (cursor);

    expect(collectedIds.length).toBe(5);

    const reconciliation = await assertWalletReconciled(ctx.baseUrl, wallet.id);
    expect(reconciliation.storedBalance.amount).toBe('1250.00');
    expect(reconciliation.checkedEntries).toBe(5);
  });

  it('guarantees full SQL atomicity across wallet, ledger, inbox, and outbox on mid-transaction failure', async () => {
    const uow = ctx.app.get<WageringUnitOfWorkPort>(WAGERING_UNIT_OF_WORK);
    const walletId = uuidv7();

    await expect(
      uow.executeInTransaction(async (repo) => {
        const wallet = Wallet.open({
          id: walletId,
          playerId: 'atomic-player',
          initialBalance: Money.from({ amount: '100.00', currency: 'BRL' }),
        });
        await repo.insertWallet(wallet);

        const inbox = InboxMessage.receive({
          consumerName: 'atomic-test',
          messageId: 'msg-atomic-1',
          payloadHash: 'a'.repeat(64),
        });
        inbox.markProcessed(new Date());
        await repo.tryInsertInboxMessage(inbox);

        throw new Error('Simulated crash mid-transaction before commit');
      }),
    ).rejects.toThrow('Simulated crash mid-transaction');

    const readRepo = uow.getReadRepository();
    expect(await readRepo.findWalletById(walletId)).toBeNull();
    const inboxRows = await ctx.em
      .getConnection()
      .execute(`SELECT * FROM "inbox_messages" WHERE "message_id" = 'msg-atomic-1'`);
    expect(inboxRows.length).toBe(0);
  });

  it('consumes SQS messages atomically via Inbox and deduplicates redeliveries', async () => {
    const walletRes = await fetch(`${ctx.baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId: uuidv7(),
        initialBalance: { amount: '100.00', currency: 'BRL' },
      }),
    });
    const wallet = (await walletRes.json()) as { id: string; playerId: string };

    const consumer = ctx.app.get(WagerSqsConsumer);
    const msgId = `msg-${uuidv7()}`;
    const validMessageBody = JSON.stringify({
      messageId: msgId,
      type: 'WagerTransactionRequested',
      occurredAt: new Date().toISOString(),
      data: {
        providerId: 'provider-sqs',
        externalTransactionId: `ext-${msgId}`,
        idempotencyKey: `provider-sqs:ext-${msgId}`,
        playerId: wallet.playerId,
        walletId: wallet.id,
        roundId: 'round-sqs-1',
        gameId: 'fortune-chimp',
        kind: 'BET',
        money: { amount: '30.00', currency: 'BRL' },
      },
    });

    await ctx.sqsClient.send(
      new SendMessageCommand({
        QueueUrl: ctx.wagerQueueUrl,
        MessageBody: validMessageBody,
        MessageGroupId: wallet.id,
        MessageDeduplicationId: `dedup-1-${uuidv7()}`,
      }),
    );
    expect(await consumer.pollOnce(1)).toBe(1);

    // Redeliver identical messageId -> deduplicated by persistent Inbox
    await ctx.sqsClient.send(
      new SendMessageCommand({
        QueueUrl: ctx.wagerQueueUrl,
        MessageBody: validMessageBody,
        MessageGroupId: wallet.id,
        MessageDeduplicationId: `dedup-2-${uuidv7()}`,
      }),
    );
    expect(await consumer.pollOnce(1)).toBe(1);

    const rec = await assertWalletReconciled(ctx.baseUrl, wallet.id);
    expect(rec.storedBalance.amount).toBe('70.00');
    expect(rec.checkedEntries).toBe(2);
  });

  it('rejects PENDING_REFERENCE with REFERENCE_NOT_FOUND once retries are exhausted and publishes outbox events', async () => {
    const walletRes = await fetch(`${ctx.baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId: uuidv7(),
        initialBalance: { amount: '100.00', currency: 'BRL' },
      }),
    });
    const wallet = (await walletRes.json()) as { id: string; playerId: string };

    const refundRes = await fetch(`${ctx.baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'provider-a:orphan-refund',
      },
      body: JSON.stringify({
        providerId: 'provider-a',
        externalTransactionId: 'orphan-refund',
        playerId: wallet.playerId,
        walletId: wallet.id,
        roundId: 'round-orphan',
        gameId: 'fortune-chimp',
        kind: 'REFUND',
        money: { amount: '25.00', currency: 'BRL' },
        referenceExternalTransactionId: 'never-arriving-bet',
      }),
    });
    expect(refundRes.status).toBe(202);
    const refundBody = (await refundRes.json()) as { transactionId: string };

    const reprocessor = ctx.app.get(ReprocessPendingReferencesUseCase);
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 85));
      await reprocessor.executeBatch(10);
    }

    const finalTxRes = await fetch(
      `${ctx.baseUrl}/wagering/transactions/${refundBody.transactionId}`,
    );
    const finalTx = (await finalTxRes.json()) as { status: string; failureCode: string };
    expect(finalTx.status).toBe('REJECTED');
    expect(finalTx.failureCode).toBe(FailureCode.ReferenceNotFound);

    const outboxWorker = ctx.app.get(OutboxPublisherWorker);
    const publishedCount = await outboxWorker.publishPendingBatch(20);
    expect(publishedCount).toBe(3);

    await assertWalletReconciled(ctx.baseUrl, wallet.id);
  });
});
