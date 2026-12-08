import { v7 as uuidv7 } from 'uuid';
import { WageringTransactionalRepository } from '@application/ports/wagering-unit-of-work.port';
import { OutboxMessage } from '@domain/entities/outbox-message';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '@domain/entities/wager-transaction';
import { Wallet } from '@domain/entities/wallet';
import { LedgerDirection } from '@domain/entities/wallet-ledger-entry';
import { FailureCode } from '@domain/errors/domain.error';
import {
  WagerTransactionPendingReference,
  WagerTransactionProcessed,
  WagerTransactionRejected,
  WalletBalanceChanged,
} from '@domain/events/integration-event';

export interface EvaluationOptions {
  correlationId: string;
  causationId?: string;
  now: Date;
  maxPendingRefAttempts: number;
  basePendingRefDelayMs: number;
  maxPendingRefDelayMs: number;
  isReprocessingPendingRef: boolean;
}

export interface EvaluationOutcome {
  status: WagerTransactionStatus;
  failureCode?: FailureCode;
  outboxMessages: OutboxMessage[];
}

export async function evaluateAndApplyWagerTransaction(
  tx: WagerTransaction,
  wallet: Wallet,
  repo: WageringTransactionalRepository,
  options: EvaluationOptions,
): Promise<EvaluationOutcome> {
  const {
    correlationId,
    causationId,
    now,
    maxPendingRefAttempts,
    basePendingRefDelayMs,
    maxPendingRefDelayMs,
    isReprocessingPendingRef,
  } = options;

  const rejectWith = async (code: FailureCode): Promise<EvaluationOutcome> => {
    tx.reject(code, now);
    await repo.updatePendingTransaction(tx);

    const rejectedEvent = WagerTransactionRejected.from(tx, code, wallet.balance.toJSON(), {
      eventId: uuidv7(),
      correlationId,
      causationId,
      occurredAt: now,
    });
    const outbox = [OutboxMessage.enqueue(rejectedEvent)];
    await repo.insertOutboxMessages(outbox);

    return {
      status: WagerTransactionStatus.Rejected,
      failureCode: code,
      outboxMessages: outbox,
    };
  };

  if (tx.playerId !== wallet.playerId) {
    return rejectWith(FailureCode.WalletPlayerMismatch);
  }

  if (tx.money.currency !== wallet.currency) {
    return rejectWith(FailureCode.CurrencyMismatch);
  }

  if (tx.affectsBalance() && !tx.money.isPositive()) {
    return rejectWith(FailureCode.InvalidTransactionAmount);
  }

  let reference: WagerTransaction | null = null;
  if (tx.requiresReference() && tx.referenceExternalTransactionId) {
    reference = await repo.findTransactionByProviderExternalId(
      tx.providerId,
      tx.referenceExternalTransactionId,
    );

    const referenceNotReady =
      !reference ||
      reference.status === WagerTransactionStatus.Pending ||
      reference.status === WagerTransactionStatus.PendingReference;

    if (referenceNotReady) {
      if (!isReprocessingPendingRef) {
        const nextRetryAt = new Date(now.getTime() + basePendingRefDelayMs);
        tx.markPendingReference(nextRetryAt);
        await repo.updatePendingTransaction(tx);

        const pendingEvent = WagerTransactionPendingReference.from(tx, {
          eventId: uuidv7(),
          correlationId,
          causationId,
          occurredAt: now,
        });
        const outbox = [OutboxMessage.enqueue(pendingEvent)];
        await repo.insertOutboxMessages(outbox);

        return {
          status: WagerTransactionStatus.PendingReference,
          outboxMessages: outbox,
        };
      }

      const nextAttemptNumber = tx.retryCount + 1;
      if (nextAttemptNumber >= maxPendingRefAttempts) {
        return rejectWith(FailureCode.ReferenceNotFound);
      }

      const backoffMs = Math.min(
        basePendingRefDelayMs * Math.pow(2, nextAttemptNumber),
        maxPendingRefDelayMs,
      );
      tx.scheduleNextReferenceRetry(new Date(now.getTime() + backoffMs));
      await repo.updatePendingTransaction(tx);

      return {
        status: WagerTransactionStatus.PendingReference,
        outboxMessages: [],
      };
    }

    if (!reference) {
      return rejectWith(FailureCode.ReferenceNotFound);
    }

    if (
      reference.id === tx.id ||
      reference.providerId !== tx.providerId ||
      reference.playerId !== tx.playerId ||
      reference.walletId !== tx.walletId ||
      reference.money.currency !== tx.money.currency ||
      reference.roundId !== tx.roundId
    ) {
      return rejectWith(FailureCode.ReferenceContextMismatch);
    }

    if (tx.kind === WagerTransactionKind.Refund && reference.kind !== WagerTransactionKind.Bet) {
      return rejectWith(FailureCode.InvalidReferenceKind);
    }

    if (
      tx.kind === WagerTransactionKind.Rollback &&
      reference.kind !== WagerTransactionKind.Bet &&
      reference.kind !== WagerTransactionKind.Win &&
      reference.kind !== WagerTransactionKind.Refund
    ) {
      return rejectWith(FailureCode.InvalidReferenceKind);
    }

    if (reference.status !== WagerTransactionStatus.Processed) {
      return rejectWith(FailureCode.ReferenceNotProcessed);
    }

    if (!tx.money.equals(reference.money)) {
      return rejectWith(FailureCode.ReferenceAmountMismatch);
    }

    const alreadyReversed = await repo.hasProcessedReversalForReference(reference.id);
    if (alreadyReversed) {
      return rejectWith(FailureCode.ReferenceAlreadyReversed);
    }
  }

  if (!tx.affectsBalance()) {
    tx.markProcessed(reference?.id, now);
    await repo.updatePendingTransaction(tx);

    const processedEvent = WagerTransactionProcessed.from(tx, wallet.balance.toJSON(), {
      eventId: uuidv7(),
      correlationId,
      causationId,
      occurredAt: now,
    });
    const outbox = [OutboxMessage.enqueue(processedEvent)];
    await repo.insertOutboxMessages(outbox);

    return {
      status: WagerTransactionStatus.Processed,
      outboxMessages: outbox,
    };
  }

  const direction = tx.ledgerDirectionFor(reference ?? undefined);

  if (direction === LedgerDirection.Debit) {
    if (wallet.balance.isLessThan(tx.money)) {
      return rejectWith(FailureCode.InsufficientFunds);
    }

    const ledgerEntry = wallet.debit({
      entryId: uuidv7(),
      transactionId: tx.id,
      amount: tx.money,
      occurredAt: now,
    });

    tx.markProcessed(reference?.id, now);
    await repo.updateWallet(wallet);
    await repo.updatePendingTransaction(tx);
    await repo.insertLedgerEntry(ledgerEntry);

    const processedEvent = WagerTransactionProcessed.from(tx, wallet.balance.toJSON(), {
      eventId: uuidv7(),
      correlationId,
      causationId,
      occurredAt: now,
    });
    const balanceEvent = WalletBalanceChanged.from(wallet, ledgerEntry, {
      eventId: uuidv7(),
      correlationId,
      causationId: processedEvent.eventId,
      occurredAt: now,
    });

    const outbox = [OutboxMessage.enqueue(processedEvent), OutboxMessage.enqueue(balanceEvent)];
    await repo.insertOutboxMessages(outbox);

    return {
      status: WagerTransactionStatus.Processed,
      outboxMessages: outbox,
    };
  }

  const ledgerEntry = wallet.credit({
    entryId: uuidv7(),
    transactionId: tx.id,
    amount: tx.money,
    occurredAt: now,
  });

  tx.markProcessed(reference?.id, now);
  await repo.updateWallet(wallet);
  await repo.updatePendingTransaction(tx);
  await repo.insertLedgerEntry(ledgerEntry);

  const processedEvent = WagerTransactionProcessed.from(tx, wallet.balance.toJSON(), {
    eventId: uuidv7(),
    correlationId,
    causationId,
    occurredAt: now,
  });
  const balanceEvent = WalletBalanceChanged.from(wallet, ledgerEntry, {
    eventId: uuidv7(),
    correlationId,
    causationId: processedEvent.eventId,
    occurredAt: now,
  });

  const outbox = [OutboxMessage.enqueue(processedEvent), OutboxMessage.enqueue(balanceEvent)];
  await repo.insertOutboxMessages(outbox);

  return {
    status: WagerTransactionStatus.Processed,
    outboxMessages: outbox,
  };
}
