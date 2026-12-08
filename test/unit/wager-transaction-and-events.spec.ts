import { describe, expect, it } from 'bun:test';
import { InboxMessage } from '@domain/entities/inbox-message';
import { OutboxMessage } from '@domain/entities/outbox-message';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '@domain/entities/wager-transaction';
import { Wallet } from '@domain/entities/wallet';
import { LedgerDirection } from '@domain/entities/wallet-ledger-entry';
import {
  FailureCode,
  InvalidTransactionError,
  InvalidTransactionStateError,
} from '@domain/errors/domain.error';
import {
  WagerTransactionPendingReference,
  WagerTransactionProcessed,
  WagerTransactionRejected,
  WalletBalanceChanged,
} from '@domain/events/integration-event';
import { Money } from '@domain/value-objects/money';
import { computeWagerPayloadHash } from '@shared/canonical-hash';

function buildTx(
  kind: WagerTransactionKind,
  referenceExternalTransactionId?: string,
  amount: string = '25.00',
): WagerTransaction {
  const money = Money.from({ amount, currency: 'BRL' });
  const payloadHash = computeWagerPayloadHash({
    providerId: 'provider-a',
    externalTransactionId: `ext-${kind.toLowerCase()}`,
    playerId: 'player-1',
    walletId: 'wallet-1',
    roundId: 'round-1',
    gameId: 'fortune-chimp',
    kind,
    money: money.toJSON(),
    referenceExternalTransactionId,
  });

  return WagerTransaction.create({
    id: `tx-${kind.toLowerCase()}`,
    providerId: 'provider-a',
    externalTransactionId: `ext-${kind.toLowerCase()}`,
    idempotencyKey: `provider-a:ext-${kind.toLowerCase()}`,
    payloadHash,
    walletId: 'wallet-1',
    playerId: 'player-1',
    roundId: 'round-1',
    gameId: 'fortune-chimp',
    kind,
    money,
    referenceExternalTransactionId,
  });
}

describe('WagerTransaction, Canonical Payload Hash, Inbox/Outbox & IntegrationEvents', () => {
  it('enforces external kind restrictions and reference requirements per operation kind', () => {
    expect(() => buildTx(WagerTransactionKind.Opening)).toThrow(InvalidTransactionError);
    expect(() => buildTx(WagerTransactionKind.Refund)).toThrow(InvalidTransactionError);
    expect(() => buildTx(WagerTransactionKind.Rollback)).toThrow(InvalidTransactionError);
    expect(() => buildTx(WagerTransactionKind.Bet, 'some-ref')).toThrow(InvalidTransactionError);

    const bet = buildTx(WagerTransactionKind.Bet);
    expect(bet.status).toBe(WagerTransactionStatus.Pending);
    expect(bet.requiresReference()).toBe(false);
    expect(bet.affectsBalance()).toBe(true);
    expect(bet.ledgerDirectionFor()).toBe(LedgerDirection.Debit);

    const win = buildTx(WagerTransactionKind.Win);
    expect(win.affectsBalance()).toBe(true);
    expect(win.ledgerDirectionFor()).toBe(LedgerDirection.Credit);

    const loss = buildTx(WagerTransactionKind.Loss, undefined, '0.00');
    expect(loss.affectsBalance()).toBe(false);
    expect(() => loss.ledgerDirectionFor()).toThrow(InvalidTransactionError);

    const refund = buildTx(WagerTransactionKind.Refund, 'ext-bet');
    expect(refund.requiresReference()).toBe(true);
    expect(refund.ledgerDirectionFor(bet)).toBe(LedgerDirection.Credit);

    const rollbackOfBet = buildTx(WagerTransactionKind.Rollback, 'ext-bet');
    expect(rollbackOfBet.ledgerDirectionFor(bet)).toBe(LedgerDirection.Credit);
    expect(rollbackOfBet.ledgerDirectionFor(win)).toBe(LedgerDirection.Debit);
    expect(rollbackOfBet.ledgerDirectionFor(refund)).toBe(LedgerDirection.Debit);
  });

  it('prevents state transitions once a transaction reaches PROCESSED, REJECTED, or FAILED', () => {
    const processedTx = buildTx(WagerTransactionKind.Bet);
    processedTx.markProcessed(undefined, new Date());
    expect(processedTx.isTerminal()).toBe(true);
    expect(() => processedTx.reject(FailureCode.InsufficientFunds)).toThrow(
      InvalidTransactionStateError,
    );
    expect(() => processedTx.markPendingReference()).toThrow(InvalidTransactionStateError);
    expect(() => processedTx.fail(FailureCode.PermanentInfrastructureFailure)).toThrow(
      InvalidTransactionStateError,
    );

    const rejectedTx = buildTx(WagerTransactionKind.Bet);
    rejectedTx.markPendingReference();
    expect(rejectedTx.isTerminal()).toBe(false);
    rejectedTx.reject(FailureCode.ReferenceNotFound);
    expect(rejectedTx.isTerminal()).toBe(true);
    expect(() => rejectedTx.markProcessed(undefined, new Date())).toThrow(
      InvalidTransactionStateError,
    );

    const failedTx = buildTx(WagerTransactionKind.Win);
    failedTx.fail(FailureCode.PermanentInfrastructureFailure);
    expect(failedTx.isTerminal()).toBe(true);
    expect(failedTx.status).toBe(WagerTransactionStatus.Failed);
    expect(() => failedTx.reject(FailureCode.InsufficientFunds)).toThrow(
      InvalidTransactionStateError,
    );
  });

  it('detects idempotency payload hash equivalence and divergence deterministically', () => {
    const hashA = computeWagerPayloadHash({
      providerId: 'provider-a',
      externalTransactionId: 'tx-100',
      playerId: 'player-1',
      walletId: 'wallet-1',
      roundId: 'round-1',
      gameId: 'fortune-chimp',
      kind: 'BET',
      money: { amount: '25.0', currency: 'brl' },
    });

    const hashSameNormalized = computeWagerPayloadHash({
      walletId: 'wallet-1',
      roundId: 'round-1',
      providerId: 'provider-a',
      playerId: 'player-1',
      money: { currency: 'BRL', amount: '25.00' },
      kind: 'bet',
      gameId: 'fortune-chimp',
      externalTransactionId: 'tx-100',
    });

    const hashDivergentAmount = computeWagerPayloadHash({
      providerId: 'provider-a',
      externalTransactionId: 'tx-100',
      playerId: 'player-1',
      walletId: 'wallet-1',
      roundId: 'round-1',
      gameId: 'fortune-chimp',
      kind: 'BET',
      money: { amount: '30.00', currency: 'BRL' },
    });

    expect(hashA).toBe(hashSameNormalized);
    expect(hashA).not.toBe(hashDivergentAmount);

    const tx = buildTx(WagerTransactionKind.Bet);
    expect(tx.matchesPayload(tx.payloadHash)).toBe(true);
    expect(tx.matchesPayload(hashDivergentAmount)).toBe(false);
  });

  it('manages InboxMessage, OutboxMessage exponential backoff, and typed IntegrationEvent envelopes', () => {
    const inbox = InboxMessage.receive({
      consumerName: 'wager-sqs',
      messageId: 'msg-1',
      payloadHash: 'abc123',
    });
    expect(inbox.isProcessed()).toBe(false);
    const now = new Date('2026-07-29T15:00:00.000Z');
    inbox.markProcessed(now);
    expect(inbox.isProcessed()).toBe(true);

    const wallet = Wallet.open({
      id: 'wallet-1',
      playerId: 'player-1',
      initialBalance: Money.from({ amount: '100.00', currency: 'BRL' }),
      createdAt: now,
    });
    const entry = wallet.debit({
      entryId: 'entry-1',
      transactionId: 'tx-bet',
      amount: Money.from({ amount: '25.00', currency: 'BRL' }),
      occurredAt: now,
    });

    const balanceEvent = WalletBalanceChanged.from(wallet, entry, {
      eventId: 'evt-1',
      correlationId: 'corr-1',
      causationId: 'cause-1',
      occurredAt: now,
    });
    const serialized = balanceEvent.toJSON();
    expect(serialized.eventType).toBe('WalletBalanceChanged');
    expect(serialized.version).toBe(1);
    expect(serialized.data.balanceBefore).toEqual({ amount: '100.00', currency: 'BRL' });
    expect(serialized.data.balanceAfter).toEqual({ amount: '75.00', currency: 'BRL' });
    expect(serialized.data.walletVersion).toBe(2);

    const outbox = OutboxMessage.enqueue(balanceEvent);
    expect(outbox.isPending()).toBe(true);
    expect(outbox.isDue(now)).toBe(true);

    outbox.scheduleRetry(now, 1000);
    expect(outbox.attempts).toBe(1);
    expect(outbox.isDue(now)).toBe(false);
    expect(outbox.isDue(new Date(now.getTime() + 1000))).toBe(true);

    outbox.markPublished(new Date(now.getTime() + 1500));
    expect(outbox.isPending()).toBe(false);

    // Also verify WagerTransactionProcessed, Rejected, PendingReference event types
    const bet = buildTx(WagerTransactionKind.Bet);
    bet.markProcessed(undefined, now);
    expect(
      WagerTransactionProcessed.from(bet, wallet.balance.toJSON(), {
        eventId: 'evt-2',
        correlationId: 'corr-1',
        occurredAt: now,
      }).eventType,
    ).toBe('WagerTransactionProcessed');

    const rej = buildTx(WagerTransactionKind.Bet);
    rej.reject(FailureCode.InsufficientFunds, now);
    expect(
      WagerTransactionRejected.from(rej, FailureCode.InsufficientFunds, wallet.balance.toJSON(), {
        eventId: 'evt-3',
        correlationId: 'corr-1',
        occurredAt: now,
      }).eventType,
    ).toBe('WagerTransactionRejected');

    const pend = buildTx(WagerTransactionKind.Refund, 'missing-bet');
    pend.markPendingReference();
    expect(
      WagerTransactionPendingReference.from(pend, {
        eventId: 'evt-4',
        correlationId: 'corr-1',
        occurredAt: now,
      }).eventType,
    ).toBe('WagerTransactionPendingReference');
  });
});
