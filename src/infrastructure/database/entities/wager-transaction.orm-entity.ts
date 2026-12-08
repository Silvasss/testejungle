import { Entity, PrimaryKey, Property, Unique } from '@mikro-orm/core';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '@domain/entities/wager-transaction';
import { FailureCode } from '@domain/errors/domain.error';
import { Money } from '@domain/value-objects/money';

@Entity({ tableName: 'wager_transactions' })
@Unique({ properties: ['idempotencyKey'], name: 'uq_wager_tx_idempotency_key' })
@Unique({
  properties: ['providerId', 'externalTransactionId'],
  name: 'uq_wager_tx_provider_external_id',
})
export class WagerTransactionOrmEntity {
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ fieldName: 'provider_id', type: 'string', length: 128 })
  providerId!: string;

  @Property({ fieldName: 'external_transaction_id', type: 'string', length: 255 })
  externalTransactionId!: string;

  @Property({ fieldName: 'idempotency_key', type: 'string', length: 255 })
  idempotencyKey!: string;

  @Property({ fieldName: 'payload_hash', type: 'string', columnType: 'char(64)' })
  payloadHash!: string;

  @Property({ fieldName: 'wallet_id', type: 'uuid' })
  walletId!: string;

  @Property({ fieldName: 'player_id', type: 'string', length: 128 })
  playerId!: string;

  @Property({ fieldName: 'round_id', type: 'string', length: 255 })
  roundId!: string;

  @Property({ fieldName: 'game_id', type: 'string', length: 255 })
  gameId!: string;

  @Property({ type: 'string', length: 32 })
  kind!: string;

  @Property({ type: 'string', columnType: 'numeric(20,2)' })
  amount!: string;

  @Property({ type: 'string', columnType: 'char(3)' })
  currency!: string;

  @Property({
    fieldName: 'reference_external_transaction_id',
    type: 'string',
    length: 255,
    nullable: true,
  })
  referenceExternalTransactionId?: string | null;

  @Property({ fieldName: 'reference_transaction_id', type: 'uuid', nullable: true })
  referenceTransactionId?: string | null;

  @Property({ type: 'string', length: 32 })
  status!: string;

  @Property({ fieldName: 'failure_code', type: 'string', length: 64, nullable: true })
  failureCode?: string | null;

  @Property({ fieldName: 'retry_count', type: 'integer', default: 0 })
  retryCount: number = 0;

  @Property({
    fieldName: 'next_retry_at',
    type: 'datetime',
    columnType: 'timestamptz',
    nullable: true,
  })
  nextRetryAt?: Date | null;

  @Property({ fieldName: 'created_at', type: 'datetime', columnType: 'timestamptz' })
  createdAt!: Date;

  @Property({
    fieldName: 'processed_at',
    type: 'datetime',
    columnType: 'timestamptz',
    nullable: true,
  })
  processedAt?: Date | null;

  static fromDomain(tx: WagerTransaction): WagerTransactionOrmEntity {
    const entity = new WagerTransactionOrmEntity();
    const moneyJson = tx.money.toJSON();
    entity.id = tx.id;
    entity.providerId = tx.providerId;
    entity.externalTransactionId = tx.externalTransactionId;
    entity.idempotencyKey = tx.idempotencyKey;
    entity.payloadHash = tx.payloadHash;
    entity.walletId = tx.walletId;
    entity.playerId = tx.playerId;
    entity.roundId = tx.roundId;
    entity.gameId = tx.gameId;
    entity.kind = tx.kind;
    entity.amount = moneyJson.amount;
    entity.currency = moneyJson.currency;
    entity.referenceExternalTransactionId = tx.referenceExternalTransactionId ?? null;
    entity.referenceTransactionId = tx.referenceTransactionId ?? null;
    entity.status = tx.status;
    entity.failureCode = tx.failureCode ?? null;
    entity.retryCount = tx.retryCount;
    entity.nextRetryAt = tx.nextRetryAt ?? null;
    entity.createdAt = tx.createdAt;
    entity.processedAt = tx.processedAt ?? null;
    return entity;
  }

  toDomain(): WagerTransaction {
    return WagerTransaction.rehydrate({
      id: this.id,
      providerId: this.providerId,
      externalTransactionId: this.externalTransactionId,
      idempotencyKey: this.idempotencyKey,
      payloadHash: this.payloadHash,
      walletId: this.walletId,
      playerId: this.playerId,
      roundId: this.roundId,
      gameId: this.gameId,
      kind: this.kind as WagerTransactionKind,
      money: Money.rehydrate({ amount: this.amount, currency: this.currency }),
      referenceExternalTransactionId: this.referenceExternalTransactionId ?? undefined,
      createdAt: new Date(this.createdAt),
      status: this.status as WagerTransactionStatus,
      referenceTransactionId: this.referenceTransactionId ?? undefined,
      failureCode: (this.failureCode as FailureCode | null) ?? undefined,
      processedAt: this.processedAt ? new Date(this.processedAt) : undefined,
      retryCount: this.retryCount,
      nextRetryAt: this.nextRetryAt ? new Date(this.nextRetryAt) : undefined,
    });
  }
}
