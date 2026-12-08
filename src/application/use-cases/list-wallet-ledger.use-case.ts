import { Inject, Injectable } from '@nestjs/common';
import {
  WAGERING_UNIT_OF_WORK,
  type WageringUnitOfWorkPort,
} from '@application/ports/wagering-unit-of-work.port';
import { LedgerDirection } from '@domain/entities/wallet-ledger-entry';
import { EntityNotFoundError } from '@domain/errors/domain.error';
import { MoneyProps } from '@domain/value-objects/money';
import { decodeLedgerCursor } from '@infrastructure/database/repositories/mikro-orm-wagering-unit-of-work';

export interface LedgerEntryView {
  id: string;
  walletId: string;
  transactionId: string;
  direction: LedgerDirection;
  money: MoneyProps;
  balanceBefore: MoneyProps;
  balanceAfter: MoneyProps;
  createdAt: string;
}

export interface ListWalletLedgerOutput {
  walletId: string;
  items: LedgerEntryView[];
  nextCursor: string | null;
}

@Injectable()
export class ListWalletLedgerUseCase {
  constructor(
    @Inject(WAGERING_UNIT_OF_WORK)
    private readonly uow: WageringUnitOfWorkPort,
  ) {}

  async execute(params: {
    walletId: string;
    cursor?: string;
    limit?: number;
  }): Promise<ListWalletLedgerOutput> {
    const repo = this.uow.getReadRepository();
    const wallet = await repo.findWalletById(params.walletId);
    if (!wallet) {
      throw new EntityNotFoundError('Wallet', params.walletId);
    }

    const decodedCursor = params.cursor
      ? decodeLedgerCursor(params.cursor, params.walletId)
      : undefined;
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);

    const page = await repo.listLedgerEntries({
      walletId: params.walletId,
      cursor: decodedCursor,
      limit,
    });

    return {
      walletId: params.walletId,
      items: page.items.map((entry) => ({
        id: entry.id,
        walletId: entry.walletId,
        transactionId: entry.transactionId,
        direction: entry.direction,
        money: entry.money.toJSON(),
        balanceBefore: entry.balanceBefore.toJSON(),
        balanceAfter: entry.balanceAfter.toJSON(),
        createdAt: entry.createdAt.toISOString(),
      })),
      nextCursor: page.nextCursor,
    };
  }
}
