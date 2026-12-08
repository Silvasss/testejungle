import { Entity, PrimaryKey, Property, Unique } from '@mikro-orm/core';
import { Wallet } from '@domain/entities/wallet';
import { Money } from '@domain/value-objects/money';

@Entity({ tableName: 'wallets' })
@Unique({ properties: ['playerId', 'currency'], name: 'uq_wallets_player_currency' })
export class WalletOrmEntity {
  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ fieldName: 'player_id', type: 'string', length: 128 })
  playerId!: string;

  @Property({ type: 'string', columnType: 'char(3)' })
  currency!: string;

  @Property({ type: 'string', columnType: 'numeric(20,2)' })
  balance!: string;

  @Property({ type: 'integer' })
  version!: number;

  @Property({ fieldName: 'created_at', type: 'datetime', columnType: 'timestamptz' })
  createdAt!: Date;

  @Property({ fieldName: 'updated_at', type: 'datetime', columnType: 'timestamptz' })
  updatedAt!: Date;

  static fromDomain(wallet: Wallet): WalletOrmEntity {
    const entity = new WalletOrmEntity();
    const balanceJson = wallet.balance.toJSON();
    entity.id = wallet.id;
    entity.playerId = wallet.playerId;
    entity.currency = wallet.currency;
    entity.balance = balanceJson.amount;
    entity.version = wallet.version;
    entity.createdAt = wallet.createdAt;
    entity.updatedAt = wallet.updatedAt;
    return entity;
  }

  toDomain(): Wallet {
    const currency = this.currency.trim();
    return Wallet.rehydrate({
      id: this.id,
      playerId: this.playerId,
      currency,
      balance: Money.rehydrate({ amount: this.balance, currency }),
      version: this.version,
      createdAt: new Date(this.createdAt),
      updatedAt: new Date(this.updatedAt),
    });
  }
}
