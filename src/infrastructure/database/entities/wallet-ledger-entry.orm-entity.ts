import { Entity, PrimaryKey, Property, Unique } from '@mikro-orm/core';
import { LedgerDirection, WalletLedgerEntry } from '@domain/entities/wallet-ledger-entry';
import { Money } from '@domain/value-objects/money';

@Entity({ tableName: 'wallet_ledger_entries' })
@Unique({ properties: ['walletId', 'transactionId'], name: 'uq_ledger_wallet_transaction' })
export class WalletLedgerEntryOrmEntity {
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ fieldName: 'wallet_id', type: 'uuid' })
  walletId!: string;

  @Property({ fieldName: 'transaction_id', type: 'uuid' })
  transactionId!: string;

  @Property({ type: 'string', length: 16 })
  direction!: string;

  @Property({ type: 'string', columnType: 'numeric(20,2)' })
  amount!: string;

  @Property({ type: 'string', columnType: 'char(3)' })
  currency!: string;

  @Property({ fieldName: 'balance_before', type: 'string', columnType: 'numeric(20,2)' })
  balanceBefore!: string;

  @Property({ fieldName: 'balance_after', type: 'string', columnType: 'numeric(20,2)' })
  balanceAfter!: string;

  @Property({ fieldName: 'created_at', type: 'datetime', columnType: 'timestamptz' })
  createdAt!: Date;

  static fromDomain(entry: WalletLedgerEntry): WalletLedgerEntryOrmEntity {
    const entity = new WalletLedgerEntryOrmEntity();
    const moneyJson = entry.money.toJSON();
    entity.id = entry.id;
    entity.walletId = entry.walletId;
    entity.transactionId = entry.transactionId;
    entity.direction = entry.direction;
    entity.amount = moneyJson.amount;
    entity.currency = moneyJson.currency;
    entity.balanceBefore = entry.balanceBefore.toJSON().amount;
    entity.balanceAfter = entry.balanceAfter.toJSON().amount;
    entity.createdAt = entry.createdAt;
    return entity;
  }

  toDomain(): WalletLedgerEntry {
    return WalletLedgerEntry.rehydrate({
      id: this.id,
      walletId: this.walletId,
      transactionId: this.transactionId,
      direction: this.direction as LedgerDirection,
      money: Money.rehydrate({ amount: this.amount, currency: this.currency }),
      balanceBefore: Money.rehydrate({ amount: this.balanceBefore, currency: this.currency }),
      balanceAfter: Money.rehydrate({ amount: this.balanceAfter, currency: this.currency }),
      createdAt: new Date(this.createdAt),
    });
  }
}
