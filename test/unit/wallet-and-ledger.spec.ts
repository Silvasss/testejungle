import { describe, expect, it } from 'bun:test';
import { Wallet } from '@domain/entities/wallet';
import { LedgerDirection, WalletLedgerEntry } from '@domain/entities/wallet-ledger-entry';
import {
  CurrencyMismatchError,
  InsufficientFundsError,
  InvalidWalletError,
  UnbalancedLedgerEntryError,
} from '@domain/errors/domain.error';
import { Money } from '@domain/value-objects/money';

describe('Wallet Aggregate & WalletLedgerEntry', () => {
  it('opens a wallet at version 1 and increments version strictly on balance movements', () => {
    const wallet = Wallet.open({
      id: 'wallet-1',
      playerId: 'player-1',
      initialBalance: Money.from({ amount: '100.00', currency: 'BRL' }),
    });

    expect(wallet.version).toBe(1);
    expect(wallet.balance.toJSON()).toEqual({ amount: '100.00', currency: 'BRL' });

    const debitEntry = wallet.debit({
      entryId: 'entry-1',
      transactionId: 'tx-1',
      amount: Money.from({ amount: '35.25', currency: 'BRL' }),
    });

    expect(wallet.version).toBe(2);
    expect(wallet.balance.toJSON()).toEqual({ amount: '64.75', currency: 'BRL' });
    expect(debitEntry.direction).toBe(LedgerDirection.Debit);
    expect(debitEntry.balanceBefore.toJSON().amount).toBe('100.00');
    expect(debitEntry.balanceAfter.toJSON().amount).toBe('64.75');
    expect(debitEntry.isBalanced()).toBe(true);

    const creditEntry = wallet.credit({
      entryId: 'entry-2',
      transactionId: 'tx-2',
      amount: Money.from({ amount: '15.25', currency: 'BRL' }),
    });

    expect(wallet.version).toBe(3);
    expect(wallet.balance.toJSON()).toEqual({ amount: '80.00', currency: 'BRL' });
    expect(creditEntry.direction).toBe(LedgerDirection.Credit);
    expect(creditEntry.balanceBefore.toJSON().amount).toBe('64.75');
    expect(creditEntry.balanceAfter.toJSON().amount).toBe('80.00');
    expect(creditEntry.isBalanced()).toBe(true);
  });

  it('prevents negative wallet balance and preserves version when debit fails', () => {
    const wallet = Wallet.open({
      id: 'wallet-1',
      playerId: 'player-1',
      initialBalance: Money.from({ amount: '50.00', currency: 'BRL' }),
    });

    expect(() =>
      wallet.debit({
        entryId: 'entry-fail',
        transactionId: 'tx-fail',
        amount: Money.from({ amount: '50.01', currency: 'BRL' }),
      }),
    ).toThrow(InsufficientFundsError);

    expect(wallet.balance.toJSON().amount).toBe('50.00');
    expect(wallet.version).toBe(1);
  });

  it('enforces currency matching and non-zero movement invariants on Wallet', () => {
    const wallet = Wallet.open({
      id: 'wallet-1',
      playerId: 'player-1',
      initialBalance: Money.from({ amount: '100.00', currency: 'BRL' }),
    });

    expect(() =>
      wallet.debit({
        entryId: 'e-1',
        transactionId: 'tx-1',
        amount: Money.from({ amount: '10.00', currency: 'EUR' }),
      }),
    ).toThrow(CurrencyMismatchError);

    expect(() =>
      wallet.credit({
        entryId: 'e-2',
        transactionId: 'tx-2',
        amount: Money.from({ amount: '10.00', currency: 'USD' }),
      }),
    ).toThrow(CurrencyMismatchError);

    expect(() =>
      wallet.debit({
        entryId: 'e-3',
        transactionId: 'tx-3',
        amount: Money.zero('BRL'),
      }),
    ).toThrow(InvalidWalletError);
  });

  it('enforces structural immutability and balanced arithmetic on WalletLedgerEntry', () => {
    const entry = WalletLedgerEntry.create({
      id: 'entry-1',
      walletId: 'wallet-1',
      transactionId: 'tx-1',
      direction: LedgerDirection.Debit,
      money: Money.from({ amount: '20.00', currency: 'BRL' }),
      balanceBefore: Money.from({ amount: '100.00', currency: 'BRL' }),
      balanceAfter: Money.from({ amount: '80.00', currency: 'BRL' }),
    });

    expect(Object.isFrozen(entry)).toBe(true);
    expect(entry.isBalanced()).toBe(true);

    // Unbalanced arithmetic must throw
    expect(() =>
      WalletLedgerEntry.create({
        id: 'entry-bad',
        walletId: 'wallet-1',
        transactionId: 'tx-bad',
        direction: LedgerDirection.Debit,
        money: Money.from({ amount: '20.00', currency: 'BRL' }),
        balanceBefore: Money.from({ amount: '100.00', currency: 'BRL' }),
        balanceAfter: Money.from({ amount: '85.00', currency: 'BRL' }),
      }),
    ).toThrow(UnbalancedLedgerEntryError);

    // Zero ledger entry must throw
    expect(() =>
      WalletLedgerEntry.create({
        id: 'entry-zero',
        walletId: 'wallet-1',
        transactionId: 'tx-zero',
        direction: LedgerDirection.Credit,
        money: Money.zero('BRL'),
        balanceBefore: Money.from({ amount: '100.00', currency: 'BRL' }),
        balanceAfter: Money.from({ amount: '100.00', currency: 'BRL' }),
      }),
    ).toThrow(UnbalancedLedgerEntryError);
  });
});
