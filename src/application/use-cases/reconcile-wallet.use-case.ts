import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  WAGERING_UNIT_OF_WORK,
  type WageringUnitOfWorkPort,
} from '@application/ports/wagering-unit-of-work.port';
import { EntityNotFoundError } from '@domain/errors/domain.error';
import { MoneyProps } from '@domain/value-objects/money';

export interface ReconcileWalletOutput {
  walletId: string;
  storedBalance: MoneyProps;
  calculatedBalance: MoneyProps;
  difference: MoneyProps;
  consistent: boolean;
  checkedEntries: number;
}

@Injectable()
export class ReconcileWalletUseCase {
  constructor(
    @Inject(WAGERING_UNIT_OF_WORK)
    private readonly uow: WageringUnitOfWorkPort,
    private readonly logger: PinoLogger,
  ) {}

  async execute(walletId: string, correlationId?: string): Promise<ReconcileWalletOutput> {
    const result = await this.uow.executeInTransaction(async (repo) => {
      const wallet = await repo.findWalletById(walletId, { forUpdate: true });
      if (!wallet) {
        throw new EntityNotFoundError('Wallet', walletId);
      }

      const summary = await repo.calculateLedgerSummary(wallet.id, wallet.currency);
      const difference = wallet.balance.subtract(summary.calculatedBalance);
      const consistent = difference.isZero();

      return {
        walletId: wallet.id,
        storedBalance: wallet.balance.toJSON(),
        calculatedBalance: summary.calculatedBalance.toJSON(),
        difference: difference.toJSON(),
        consistent,
        checkedEntries: summary.checkedEntries,
      };
    });

    if (!result.consistent) {
      this.logger.error(
        {
          correlationId,
          walletId: result.walletId,
          consistent: false,
          checkedEntries: result.checkedEntries,
        },
        'Wallet balance reconciliation discrepancy detected',
      );
    }

    return result;
  }
}
