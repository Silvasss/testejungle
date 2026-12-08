import { InboxMessage } from '@domain/entities/inbox-message';
import { OutboxMessage } from '@domain/entities/outbox-message';
import { WagerTransaction } from '@domain/entities/wager-transaction';
import { Wallet } from '@domain/entities/wallet';
import { WalletLedgerEntry } from '@domain/entities/wallet-ledger-entry';
import { Money } from '@domain/value-objects/money';

export interface DecodedLedgerCursor {
  walletId: string;
  createdAt: string;
  id: string;
}

export interface LedgerPage {
  items: WalletLedgerEntry[];
  nextCursor: string | null;
}

export interface LedgerAggregationSummary {
  calculatedBalance: Money;
  checkedEntries: number;
}

export interface PendingReferenceCandidate {
  id: string;
  walletId: string;
}

export interface WageringTransactionalRepository {
  findWalletById(walletId: string, options?: { forUpdate?: boolean }): Promise<Wallet | null>;
  findWalletByPlayerAndCurrency(playerId: string, currency: string): Promise<Wallet | null>;
  insertWallet(wallet: Wallet): Promise<void>;
  updateWallet(wallet: Wallet): Promise<void>;

  findTransactionById(
    transactionId: string,
    options?: { forUpdate?: boolean },
  ): Promise<WagerTransaction | null>;
  findTransactionByIdempotencyKey(idempotencyKey: string): Promise<WagerTransaction | null>;
  findTransactionByProviderExternalId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<WagerTransaction | null>;
  hasProcessedReversalForReference(referenceTransactionId: string): Promise<boolean>;
  tryInsertTransaction(transaction: WagerTransaction): Promise<{ inserted: boolean }>;
  updatePendingTransaction(transaction: WagerTransaction): Promise<void>;
  findDuePendingReferenceCandidates(
    now: Date,
    limit: number,
  ): Promise<PendingReferenceCandidate[]>;

  insertLedgerEntry(entry: WalletLedgerEntry): Promise<void>;
  listLedgerEntries(params: {
    walletId: string;
    cursor?: DecodedLedgerCursor;
    limit: number;
  }): Promise<LedgerPage>;
  calculateLedgerSummary(walletId: string, currency: string): Promise<LedgerAggregationSummary>;

  tryInsertInboxMessage(message: InboxMessage): Promise<{ inserted: boolean }>;
  insertOutboxMessages(messages: OutboxMessage[]): Promise<void>;
}

export const WAGERING_UNIT_OF_WORK = Symbol('WAGERING_UNIT_OF_WORK');

export interface WageringUnitOfWorkPort {
  executeInTransaction<T>(work: (repo: WageringTransactionalRepository) => Promise<T>): Promise<T>;
  getReadRepository(): WageringTransactionalRepository;
}
