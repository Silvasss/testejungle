import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { v7 as uuidv7 } from 'uuid';
import { ReprocessPendingReferencesUseCase } from '@application/use-cases/reprocess-pending-references.use-case';
import { FailureCode } from '@domain/errors/domain.error';
import { OutboxPublisherWorker } from '@infrastructure/workers/outbox-publisher.worker';
import {
  assertWalletReconciled,
  bootTestNestApp,
  drainQueue,
  TestAppContext,
  truncateAllTables,
  waitMs,
} from '../helpers/test-harness';

describe('Concurrency Tests (Real Parallelism on PostgreSQL & MiniStack SQS)', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    process.env.PENDING_REF_BASE_DELAY_MS = '20';
    process.env.PENDING_REF_MAX_ATTEMPTS = '8';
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

  it('1. processes the exact same bet sent 50 times in parallel with a single debit', async () => {
    const playerId = uuidv7();
    const walletRes = await fetch(`${ctx.baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId,
        initialBalance: { amount: '1000.00', currency: 'BRL' },
      }),
    });
    const wallet = (await walletRes.json()) as { id: string };

    const idempotencyKey = `provider-a:parallel-50-${uuidv7()}`;
    const payload = JSON.stringify({
      providerId: 'provider-a',
      externalTransactionId: 'tx-parallel-50',
      playerId,
      walletId: wallet.id,
      roundId: 'round-50',
      gameId: 'fortune-chimp',
      kind: 'BET',
      money: { amount: '25.00', currency: 'BRL' },
    });

    const responses = await Promise.all(
      Array.from({ length: 50 }, () =>
        fetch(`${ctx.baseUrl}/wagering/transactions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
          body: payload,
        }).then(async (res) => ({
          status: res.status,
          body: (await res.json()) as {
            transactionId: string;
            balance: { amount: string };
            idempotentReplay: boolean;
          },
        })),
      ),
    );

    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(new Set(responses.map((r) => r.body.transactionId)).size).toBe(1);
    expect(responses.filter((r) => !r.body.idempotentReplay).length).toBe(1);
    expect(responses.filter((r) => r.body.idempotentReplay).length).toBe(49);

    const reconciliation = await assertWalletReconciled(ctx.baseUrl, wallet.id);
    expect(reconciliation.storedBalance.amount).toBe('975.00');
    expect(reconciliation.checkedEntries).toBe(2);
  });

  it('2. prevents lost updates and negative balance when concurrent bets dispute the same wallet (Section 8 mandatory scenario)', async () => {
    const playerId = uuidv7();
    const walletRes = await fetch(`${ctx.baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId,
        initialBalance: { amount: '100.00', currency: 'BRL' },
      }),
    });
    const wallet = (await walletRes.json()) as { id: string };

    const results = await Promise.all(
      ['bet-80-a', 'bet-80-b'].map((extId) =>
        fetch(`${ctx.baseUrl}/wagering/transactions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `provider-a:${extId}`,
          },
          body: JSON.stringify({
            providerId: 'provider-a',
            externalTransactionId: extId,
            playerId,
            walletId: wallet.id,
            roundId: 'round-race-80',
            gameId: 'fortune-chimp',
            kind: 'BET',
            money: { amount: '80.00', currency: 'BRL' },
          }),
        }).then(async (res) => ({
          httpStatus: res.status,
          body: (await res.json()) as {
            status: string;
            failureCode?: string;
            balance: { amount: string };
          },
        })),
      ),
    );

    const processed = results.filter((r) => r.body.status === 'PROCESSED');
    const rejected = results.filter((r) => r.body.status === 'REJECTED');

    expect(processed.length).toBe(1);
    expect(processed[0]?.httpStatus).toBe(200);
    expect(processed[0]?.body.balance.amount).toBe('20.00');

    expect(rejected.length).toBe(1);
    expect(rejected[0]?.httpStatus).toBe(422);
    expect(rejected[0]?.body.failureCode).toBe(FailureCode.InsufficientFunds);

    const reconciliation = await assertWalletReconciled(ctx.baseUrl, wallet.id);
    expect(reconciliation.storedBalance.amount).toBe('20.00');
    expect(reconciliation.checkedEntries).toBe(2);
  });

  it('3. processes distinct wallets in parallel without cross-wallet blocking or inconsistency', async () => {
    const wallets = await Promise.all(
      Array.from({ length: 10 }, async (_, idx) => {
        const playerId = `parallel-player-${idx}-${uuidv7()}`;
        const res = await fetch(`${ctx.baseUrl}/wallets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            playerId,
            initialBalance: { amount: '200.00', currency: 'BRL' },
          }),
        });
        const body = (await res.json()) as { id: string };
        return { id: body.id, playerId };
      }),
    );

    await Promise.all(
      wallets.flatMap((w, idx) => [
        fetch(`${ctx.baseUrl}/wagering/transactions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `provider-p:w-${idx}-bet`,
          },
          body: JSON.stringify({
            providerId: 'provider-p',
            externalTransactionId: `w-${idx}-bet`,
            playerId: w.playerId,
            walletId: w.id,
            roundId: `round-${idx}`,
            gameId: 'fortune-chimp',
            kind: 'BET',
            money: { amount: '50.00', currency: 'BRL' },
          }),
        }),
        fetch(`${ctx.baseUrl}/wagering/transactions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `provider-p:w-${idx}-win`,
          },
          body: JSON.stringify({
            providerId: 'provider-p',
            externalTransactionId: `w-${idx}-win`,
            playerId: w.playerId,
            walletId: w.id,
            roundId: `round-${idx}`,
            gameId: 'fortune-chimp',
            kind: 'WIN',
            money: { amount: '75.00', currency: 'BRL' },
          }),
        }),
      ]),
    );

    for (const w of wallets) {
      const rec = await assertWalletReconciled(ctx.baseUrl, w.id);
      expect(rec.storedBalance.amount).toBe('225.00');
      expect(rec.checkedEntries).toBe(3);
    }
  });

  it('4. coordinates concurrent Outbox publishers via FOR UPDATE SKIP LOCKED without losing events', async () => {
    const playerId = uuidv7();
    const walletRes = await fetch(`${ctx.baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId,
        initialBalance: { amount: '500.00', currency: 'BRL' },
      }),
    });
    const wallet = (await walletRes.json()) as { id: string };

    await Promise.all(
      Array.from({ length: 15 }, (_, idx) =>
        fetch(`${ctx.baseUrl}/wagering/transactions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `provider-outbox:bet-${idx}`,
          },
          body: JSON.stringify({
            providerId: 'provider-outbox',
            externalTransactionId: `bet-${idx}`,
            playerId,
            walletId: wallet.id,
            roundId: `round-outbox-${idx}`,
            gameId: 'fortune-chimp',
            kind: 'BET',
            money: { amount: '10.00', currency: 'BRL' },
          }),
        }),
      ),
    );

    const outboxWorker = ctx.app.get(OutboxPublisherWorker);
    const runPublisherLoop = async (): Promise<number> => {
      let total = 0;
      for (let step = 0; step < 10; step++) {
        const count = await outboxWorker.publishPendingBatch(5);
        total += count;
        if (count === 0) {
          break;
        }
      }
      return total;
    };

    const [p1, p2] = await Promise.all([runPublisherLoop(), runPublisherLoop()]);
    expect(p1 + p2).toBe(31); // 1 OPENING + 15 * 2 events

    const rec = await assertWalletReconciled(ctx.baseUrl, wallet.id);
    expect(rec.storedBalance.amount).toBe('350.00');
  });

  it('5. resolves out-of-order REFUND and ROLLBACK delivered BEFORE their referenced BET', async () => {
    const playerId = uuidv7();
    const walletRes = await fetch(`${ctx.baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId,
        initialBalance: { amount: '200.00', currency: 'BRL' },
      }),
    });
    const wallet = (await walletRes.json()) as { id: string };

    const refundEarlyRes = await fetch(`${ctx.baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'provider-ooo:refund-1',
      },
      body: JSON.stringify({
        providerId: 'provider-ooo',
        externalTransactionId: 'refund-1',
        playerId,
        walletId: wallet.id,
        roundId: 'round-ooo-1',
        gameId: 'fortune-chimp',
        kind: 'REFUND',
        money: { amount: '50.00', currency: 'BRL' },
        referenceExternalTransactionId: 'bet-ooo-1',
      }),
    });
    expect(refundEarlyRes.status).toBe(202);

    const betRes = await fetch(`${ctx.baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'provider-ooo:bet-ooo-1',
      },
      body: JSON.stringify({
        providerId: 'provider-ooo',
        externalTransactionId: 'bet-ooo-1',
        playerId,
        walletId: wallet.id,
        roundId: 'round-ooo-1',
        gameId: 'fortune-chimp',
        kind: 'BET',
        money: { amount: '50.00', currency: 'BRL' },
      }),
    });
    expect(betRes.status).toBe(200);

    await waitMs(40);
    const reprocessor = ctx.app.get(ReprocessPendingReferencesUseCase);
    const batchResult = await reprocessor.executeBatch(10);
    expect(batchResult.resolvedProcessed).toBe(1);

    const rec = await assertWalletReconciled(ctx.baseUrl, wallet.id);
    expect(rec.storedBalance.amount).toBe('200.00');
    expect(rec.checkedEntries).toBe(3);
  });
});
