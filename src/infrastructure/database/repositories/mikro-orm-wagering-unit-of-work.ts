import { Injectable } from '@nestjs/common';
import { EntityManager, LockMode, UniqueConstraintViolationException } from '@mikro-orm/postgresql';
import type {
  DecodedLedgerCursor,
  LedgerAggregationSummary,
  LedgerPage,
  PendingReferenceCandidate,
  WageringTransactionalRepository,
  WageringUnitOfWorkPort,
} from '@application/ports/wagering-unit-of-work.port';
import { InboxMessage } from '@domain/entities/inbox-message';
import { OutboxMessage } from '@domain/entities/outbox-message';
import { WagerTransaction } from '@domain/entities/wager-transaction';
import { Wallet } from '@domain/entities/wallet';
import { WalletLedgerEntry } from '@domain/entities/wallet-ledger-entry';
import { WalletAlreadyExistsError } from '@domain/errors/domain.error';
import { Money } from '@domain/value-objects/money';
import { WalletOrmEntity } from '../entities/wallet.orm-entity';
import { WagerTransactionOrmEntity } from '../entities/wager-transaction.orm-entity';
import { WalletLedgerEntryOrmEntity } from '../entities/wallet-ledger-entry.orm-entity';
import { OutboxMessageOrmEntity } from '../entities/outbox-message.orm-entity';

export function encodeLedgerCursor(cursor: DecodedLedgerCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeLedgerCursor(rawCursor: string, expectedWalletId: string): DecodedLedgerCursor {
  try {
    const json = Buffer.from(rawCursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as Partial<DecodedLedgerCursor>;
    if (
      typeof parsed.walletId !== 'string' ||
      typeof parsed.createdAt !== 'string' ||
      typeof parsed.id !== 'string' ||
      parsed.walletId !== expectedWalletId ||
      Number.isNaN(Date.parse(parsed.createdAt))
    ) {
      throw new Error('Invalid cursor fields');
    }
    return {
      walletId: parsed.walletId,
      createdAt: parsed.createdAt,
      id: parsed.id,
    };
  } catch {
    throw new InvalidCursorError('Malformed or mismatched pagination cursor');
  }
}

export class InvalidCursorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidCursorError';
  }
}

class MikroOrmTransactionalRepository implements WageringTransactionalRepository {
  constructor(private readonly em: EntityManager) {}

  private executeSql<T = unknown>(
    sql: string,
    params: unknown[] = [],
    method: 'all' | 'get' | 'run' = 'all',
  ): Promise<T> {
    return this.em
      .getConnection()
      .execute(sql, params, method, this.em.getTransactionContext()) as Promise<T>;
  }

  async findWalletById(
    walletId: string,
    options?: { forUpdate?: boolean },
  ): Promise<Wallet | null> {
    const entity = await this.em.findOne(
      WalletOrmEntity,
      { id: walletId },
      {
        lockMode: options?.forUpdate ? LockMode.PESSIMISTIC_WRITE : undefined,
        refresh: true,
      },
    );
    return entity ? entity.toDomain() : null;
  }

  async findWalletByPlayerAndCurrency(playerId: string, currency: string): Promise<Wallet | null> {
    const entity = await this.em.findOne(
      WalletOrmEntity,
      { playerId, currency: currency.toUpperCase() },
      { refresh: true },
    );
    return entity ? entity.toDomain() : null;
  }

  async insertWallet(wallet: Wallet): Promise<void> {
    const ormEntity = WalletOrmEntity.fromDomain(wallet);
    try {
      await this.em.insert(WalletOrmEntity, ormEntity);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new WalletAlreadyExistsError(wallet.playerId, wallet.currency);
      }
      throw error;
    }
  }

  async updateWallet(wallet: Wallet): Promise<void> {
    await this.executeSql(
      `UPDATE "wallets"
       SET "balance" = ?, "version" = ?, "updated_at" = ?
       WHERE "id" = ?`,
      [
        wallet.balance.toJSON().amount,
        wallet.version,
        wallet.updatedAt.toISOString(),
        wallet.id,
      ],
      'run',
    );
  }

  async findTransactionById(
    transactionId: string,
    options?: { forUpdate?: boolean },
  ): Promise<WagerTransaction | null> {
    const entity = await this.em.findOne(
      WagerTransactionOrmEntity,
      { id: transactionId },
      {
        lockMode: options?.forUpdate ? LockMode.PESSIMISTIC_WRITE : undefined,
        refresh: true,
      },
    );
    return entity ? entity.toDomain() : null;
  }

  async findTransactionByIdempotencyKey(idempotencyKey: string): Promise<WagerTransaction | null> {
    const entity = await this.em.findOne(
      WagerTransactionOrmEntity,
      { idempotencyKey },
      { refresh: true },
    );
    return entity ? entity.toDomain() : null;
  }

  async findTransactionByProviderExternalId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<WagerTransaction | null> {
    const entity = await this.em.findOne(
      WagerTransactionOrmEntity,
      { providerId, externalTransactionId },
      { refresh: true },
    );
    return entity ? entity.toDomain() : null;
  }

  async hasProcessedReversalForReference(referenceTransactionId: string): Promise<boolean> {
    const rows = await this.executeSql<{ exists: boolean }[]>(
      `SELECT EXISTS (
         SELECT 1
         FROM "wager_transactions"
         WHERE "reference_transaction_id" = ?
           AND "status" = 'PROCESSED'
           AND "kind" IN ('REFUND', 'ROLLBACK')
       ) AS "exists"`,
      [referenceTransactionId],
      'all',
    );
    return Boolean(rows[0]?.exists);
  }

  async tryInsertTransaction(transaction: WagerTransaction): Promise<{ inserted: boolean }> {
    const moneyJson = transaction.money.toJSON();

    const rows = await this.executeSql<{ id: string }[]>(
      `INSERT INTO "wager_transactions" (
        "id",
        "provider_id",
        "external_transaction_id",
        "idempotency_key",
        "payload_hash",
        "wallet_id",
        "player_id",
        "round_id",
        "game_id",
        "kind",
        "amount",
        "currency",
        "reference_external_transaction_id",
        "reference_transaction_id",
        "status",
        "failure_code",
        "retry_count",
        "next_retry_at",
        "created_at",
        "processed_at"
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO NOTHING
      RETURNING "id"`,
      [
        transaction.id,
        transaction.providerId,
        transaction.externalTransactionId,
        transaction.idempotencyKey,
        transaction.payloadHash,
        transaction.walletId,
        transaction.playerId,
        transaction.roundId,
        transaction.gameId,
        transaction.kind,
        moneyJson.amount,
        moneyJson.currency,
        transaction.referenceExternalTransactionId ?? null,
        transaction.referenceTransactionId ?? null,
        transaction.status,
        transaction.failureCode ?? null,
        transaction.retryCount,
        transaction.nextRetryAt ? transaction.nextRetryAt.toISOString() : null,
        transaction.createdAt.toISOString(),
        transaction.processedAt ? transaction.processedAt.toISOString() : null,
      ],
      'all',
    );

    return { inserted: Array.isArray(rows) && rows.length === 1 };
  }

  async updatePendingTransaction(transaction: WagerTransaction): Promise<void> {
    await this.executeSql(
      `UPDATE "wager_transactions"
       SET "status" = ?,
           "reference_transaction_id" = ?,
           "failure_code" = ?,
           "retry_count" = ?,
           "next_retry_at" = ?,
           "processed_at" = ?
       WHERE "id" = ?`,
      [
        transaction.status,
        transaction.referenceTransactionId ?? null,
        transaction.failureCode ?? null,
        transaction.retryCount,
        transaction.nextRetryAt ? transaction.nextRetryAt.toISOString() : null,
        transaction.processedAt ? transaction.processedAt.toISOString() : null,
        transaction.id,
      ],
      'run',
    );
  }

  async findDuePendingReferenceCandidates(
    now: Date,
    limit: number,
  ): Promise<PendingReferenceCandidate[]> {
    const rows = await this.executeSql<{ id: string; wallet_id: string }[]>(
      `SELECT "id", "wallet_id"
         FROM "wager_transactions"
         WHERE "status" = 'PENDING_REFERENCE'
           AND ("next_retry_at" IS NULL OR "next_retry_at" <= ?)
         ORDER BY "next_retry_at" ASC NULLS FIRST, "created_at" ASC
         LIMIT ?`,
      [now.toISOString(), limit],
      'all',
    );

    return rows.map((row) => ({
      id: row.id,
      walletId: row.wallet_id,
    }));
  }

  async insertLedgerEntry(entry: WalletLedgerEntry): Promise<void> {
    const ormEntity = WalletLedgerEntryOrmEntity.fromDomain(entry);
    await this.em.insert(WalletLedgerEntryOrmEntity, ormEntity);
  }

  async listLedgerEntries(params: {
    walletId: string;
    cursor?: DecodedLedgerCursor;
    limit: number;
  }): Promise<LedgerPage> {
    const fetchLimit = params.limit + 1;
    let rows: Array<{
      id: string;
      wallet_id: string;
      transaction_id: string;
      direction: string;
      amount: string;
      currency: string;
      balance_before: string;
      balance_after: string;
      created_at: Date | string;
    }>;

    if (params.cursor) {
      rows = await this.executeSql(
        `SELECT "id", "wallet_id", "transaction_id", "direction", "amount", "currency",
                "balance_before", "balance_after", "created_at"
         FROM "wallet_ledger_entries"
         WHERE "wallet_id" = ?
           AND ("created_at", "id") > (?::timestamptz, ?::uuid)
         ORDER BY "created_at" ASC, "id" ASC
         LIMIT ?`,
        [params.walletId, params.cursor.createdAt, params.cursor.id, fetchLimit],
        'all',
      );
    } else {
      rows = await this.executeSql(
        `SELECT "id", "wallet_id", "transaction_id", "direction", "amount", "currency",
                "balance_before", "balance_after", "created_at"
         FROM "wallet_ledger_entries"
         WHERE "wallet_id" = ?
         ORDER BY "created_at" ASC, "id" ASC
         LIMIT ?`,
        [params.walletId, fetchLimit],
        'all',
      );
    }

    const hasMore = rows.length > params.limit;
    const pageRows = hasMore ? rows.slice(0, params.limit) : rows;

    const items = pageRows.map((row) => {
      const entity = new WalletLedgerEntryOrmEntity();
      entity.id = row.id;
      entity.walletId = row.wallet_id;
      entity.transactionId = row.transaction_id;
      entity.direction = row.direction;
      entity.amount = row.amount;
      entity.currency = row.currency.trim();
      entity.balanceBefore = row.balance_before;
      entity.balanceAfter = row.balance_after;
      entity.createdAt =
        row.created_at instanceof Date ? row.created_at : new Date(row.created_at);
      return entity.toDomain();
    });

    const lastItem = items[items.length - 1];
    const nextCursor =
      hasMore && lastItem
        ? encodeLedgerCursor({
            walletId: params.walletId,
            createdAt: lastItem.createdAt.toISOString(),
            id: lastItem.id,
          })
        : null;

    return { items, nextCursor };
  }

  async calculateLedgerSummary(
    walletId: string,
    currency: string,
  ): Promise<LedgerAggregationSummary> {
    const rows = await this.executeSql<{ checked_entries: number; net_balance: string }[]>(
      `SELECT COUNT(*)::int AS "checked_entries",
                COALESCE(
                  SUM(CASE WHEN "direction" = 'CREDIT' THEN "amount" ELSE -"amount" END),
                  0
                )::numeric(20, 2)::text AS "net_balance"
         FROM "wallet_ledger_entries"
         WHERE "wallet_id" = ?`,
      [walletId],
      'all',
    );

    const row = rows[0] ?? { checked_entries: 0, net_balance: '0.00' };
    return {
      calculatedBalance: Money.rehydrate({
        amount: row.net_balance,
        currency,
      }),
      checkedEntries: Number(row.checked_entries),
    };
  }

  async tryInsertInboxMessage(message: InboxMessage): Promise<{ inserted: boolean }> {
    const rows = await this.executeSql<{ message_id: string }[]>(
      `INSERT INTO "inbox_messages" (
        "consumer_name",
        "message_id",
        "payload_hash",
        "received_at",
        "processed_at"
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT ("consumer_name", "message_id") DO NOTHING
      RETURNING "message_id"`,
      [
        message.consumerName,
        message.messageId,
        message.payloadHash,
        message.receivedAt.toISOString(),
        message.processedAt ? message.processedAt.toISOString() : null,
      ],
      'all',
    );

    return { inserted: Array.isArray(rows) && rows.length === 1 };
  }

  async insertOutboxMessages(messages: OutboxMessage[]): Promise<void> {
    if (messages.length === 0) {
      return;
    }
    const ormEntities = messages.map((m) => OutboxMessageOrmEntity.fromDomain(m));
    await this.em.insertMany(OutboxMessageOrmEntity, ormEntities);
  }
}

function isUniqueViolation(error: unknown): boolean {
  if (error instanceof UniqueConstraintViolationException) {
    return true;
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return (error as { code?: string }).code === '23505';
  }
  return false;
}

@Injectable()
export class MikroOrmWageringUnitOfWork implements WageringUnitOfWorkPort {
  constructor(private readonly em: EntityManager) {}

  async executeInTransaction<T>(
    work: (repo: WageringTransactionalRepository) => Promise<T>,
  ): Promise<T> {
    const forked = this.em.fork({ clear: true });
    return forked.transactional(async (txEm) => {
      const repo = new MikroOrmTransactionalRepository(txEm);
      return work(repo);
    });
  }

  getReadRepository(): WageringTransactionalRepository {
    const forked = this.em.fork({ clear: true });
    return new MikroOrmTransactionalRepository(forked);
  }
}
