import { UnbalancedLedgerEntryError } from '../errors/domain.error';
import { Money } from '../value-objects/money';

export enum LedgerDirection {
  Debit = 'DEBIT',
  Credit = 'CREDIT',
}

export interface CreateLedgerEntryProps {
  id: string;
  walletId: string;
  transactionId: string;
  direction: LedgerDirection;
  money: Money;
  balanceBefore: Money;
  balanceAfter: Money;
  createdAt?: Date;
}

export interface LedgerEntryState {
  id: string;
  walletId: string;
  transactionId: string;
  direction: LedgerDirection;
  money: Money;
  balanceBefore: Money;
  balanceAfter: Money;
  createdAt: Date;
}

export class WalletLedgerEntry {
  private constructor(
    public readonly id: string,
    public readonly walletId: string,
    public readonly transactionId: string,
    public readonly direction: LedgerDirection,
    public readonly money: Money,
    public readonly balanceBefore: Money,
    public readonly balanceAfter: Money,
    public readonly createdAt: Date,
  ) {
    Object.freeze(this);
  }

  static create(props: CreateLedgerEntryProps): WalletLedgerEntry {
    if (!props.id?.trim() || !props.walletId?.trim() || !props.transactionId?.trim()) {
      throw new UnbalancedLedgerEntryError(
        'Ledger entry requires non-empty id, walletId, and transactionId',
      );
    }

    if (!props.money.isPositive()) {
      throw new UnbalancedLedgerEntryError(
        `Ledger entry amount must be strictly positive, got ${props.money.toString()}`,
      );
    }

    if (props.balanceBefore.isNegative() || props.balanceAfter.isNegative()) {
      throw new UnbalancedLedgerEntryError(
        'Ledger entry balanceBefore and balanceAfter cannot be negative',
      );
    }

    const entry = new WalletLedgerEntry(
      props.id.trim(),
      props.walletId.trim(),
      props.transactionId.trim(),
      props.direction,
      props.money,
      props.balanceBefore,
      props.balanceAfter,
      props.createdAt ?? new Date(),
    );

    if (!entry.isBalanced()) {
      throw new UnbalancedLedgerEntryError(
        `Ledger entry arithmetic mismatch: ${props.balanceBefore.toString()} ${
          props.direction === LedgerDirection.Credit ? '+' : '-'
        } ${props.money.toString()} !== ${props.balanceAfter.toString()}`,
      );
    }

    return entry;
  }

  static rehydrate(state: LedgerEntryState): WalletLedgerEntry {
    return new WalletLedgerEntry(
      state.id,
      state.walletId,
      state.transactionId,
      state.direction,
      state.money,
      state.balanceBefore,
      state.balanceAfter,
      state.createdAt,
    );
  }

  /**
   * Verifies balanceBefore ± money === balanceAfter.
   */
  isBalanced(): boolean {
    const expectedAfter =
      this.direction === LedgerDirection.Credit
        ? this.balanceBefore.add(this.money)
        : this.balanceBefore.subtract(this.money);

    return expectedAfter.equals(this.balanceAfter);
  }
}
