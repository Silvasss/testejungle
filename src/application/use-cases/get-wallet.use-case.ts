import { Inject, Injectable } from '@nestjs/common';
import {
  WAGERING_UNIT_OF_WORK,
  type WageringUnitOfWorkPort,
} from '@application/ports/wagering-unit-of-work.port';
import { EntityNotFoundError } from '@domain/errors/domain.error';
import { MoneyProps } from '@domain/value-objects/money';

export interface WalletView {
  id: string;
  playerId: string;
  balance: MoneyProps;
  version: number;
  createdAt: string;
  updatedAt: string;
}

@Injectable()
export class GetWalletUseCase {
  constructor(
    @Inject(WAGERING_UNIT_OF_WORK)
    private readonly uow: WageringUnitOfWorkPort,
  ) {}

  async execute(walletId: string): Promise<WalletView> {
    const repo = this.uow.getReadRepository();
    const wallet = await repo.findWalletById(walletId);
    if (!wallet) {
      throw new EntityNotFoundError('Wallet', walletId);
    }

    return {
      id: wallet.id,
      playerId: wallet.playerId,
      balance: wallet.balance.toJSON(),
      version: wallet.version,
      createdAt: wallet.createdAt.toISOString(),
      updatedAt: wallet.updatedAt.toISOString(),
    };
  }
}
