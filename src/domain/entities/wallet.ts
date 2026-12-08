import {
  CurrencyMismatchError,
  InsufficientFundsError,
  InvalidWalletError,
} from '../errors/domain.error';
import { Money } from '../value-objects/money';
import { LedgerDirection, WalletLedgerEntry } from './wallet-ledger-entry';

export interface OpenWalletProps {
  id: string;
  playerId: string;
  initialBalance: Money;
  createdAt?: Date;
}

export interface WalletState {
  id: string;
  playerId: string;
  currency: string;
  balance: Money;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface WalletMovementProps {
  entryId: string;
  transactionId: string;
  amount: Money;
  occurredAt?: Date;
}

export class Wallet {
  private constructor(
    public readonly id: string,
    public readonly playerId: string,
    public readonly currency: string,
    private _balance: Money,
    private _version: number,
    public readonly createdAt: Date,
    private _updatedAt: Date,
  ) {}

  static open(props: OpenWalletProps): Wallet {
    const id = props.id?.trim();
    const playerId = props.playerId?.trim();
    if (!id) {
      throw new InvalidWalletError('Wallet id cannot be empty');
    }
    if (!playerId) {
      throw new InvalidWalletError('Wallet playerId cannot be empty');
    }
    if (props.initialBalance.isNegative()) {
      throw new InvalidWalletError('Initial wallet balance cannot be negative');
    }

    const now = props.createdAt ?? new Date();
    return new Wallet(
      id,
      playerId,
      props.initialBalance.currency,
      props.initialBalance,
      1,
      now,
      now,
    );
  }

  static rehydrate(state: WalletState): Wallet {
    return new Wallet(
      state.id,
      state.playerId,
      state.currency,
      state.balance,
      state.version,
      state.createdAt,
      state.updatedAt,
    );
  }

  get balance(): Money {
    return this._balance;
  }

  get version(): number {
    return this._version;
  }

  get updatedAt(): Date {
    return this._updatedAt;
  }

  debit(props: WalletMovementProps): WalletLedgerEntry {
    this.assertSameCurrency(props.amount);
    if (!props.amount.isPositive()) {
      throw new InvalidWalletError('Debit amount must be strictly positive');
    }

    if (this._balance.isLessThan(props.amount)) {
      throw new InsufficientFundsError(
        this.id,
        this._balance.toString(),
        props.amount.toString(),
      );
    }

    const occurredAt = props.occurredAt ?? new Date();
    const balanceBefore = this._balance;
    const balanceAfter = this._balance.subtract(props.amount);

    const entry = WalletLedgerEntry.create({
      id: props.entryId,
      walletId: this.id,
      transactionId: props.transactionId,
      direction: LedgerDirection.Debit,
      money: props.amount,
      balanceBefore,
      balanceAfter,
      createdAt: occurredAt,
    });

    this._balance = balanceAfter;
    this._version += 1;
    this._updatedAt = occurredAt;

    return entry;
  }

  credit(props: WalletMovementProps): WalletLedgerEntry {
    this.assertSameCurrency(props.amount);
    if (!props.amount.isPositive()) {
      throw new InvalidWalletError('Credit amount must be strictly positive');
    }

    const occurredAt = props.occurredAt ?? new Date();
    const balanceBefore = this._balance;
    const balanceAfter = this._balance.add(props.amount);

    const entry = WalletLedgerEntry.create({
      id: props.entryId,
      walletId: this.id,
      transactionId: props.transactionId,
      direction: LedgerDirection.Credit,
      money: props.amount,
      balanceBefore,
      balanceAfter,
      createdAt: occurredAt,
    });

    this._balance = balanceAfter;
    this._version += 1;
    this._updatedAt = occurredAt;

    return entry;
  }

  private assertSameCurrency(money: Money): void {
    if (this.currency !== money.currency) {
      throw new CurrencyMismatchError(this.currency, money.currency);
    }
  }
}
