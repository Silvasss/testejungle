import { Inject, Injectable } from '@nestjs/common';
import {
  WAGERING_UNIT_OF_WORK,
  type WageringUnitOfWorkPort,
} from '@application/ports/wagering-unit-of-work.port';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '@domain/entities/wager-transaction';
import { EntityNotFoundError, FailureCode } from '@domain/errors/domain.error';
import { MoneyProps } from '@domain/value-objects/money';

export interface WagerTransactionView {
  transactionId: string;
  providerId: string;
  externalTransactionId: string;
  idempotencyKey: string;
  walletId: string;
  playerId: string;
  roundId: string;
  gameId: string;
  kind: WagerTransactionKind;
  status: WagerTransactionStatus;
  money: MoneyProps;
  balance?: MoneyProps;
  referenceExternalTransactionId?: string;
  referenceTransactionId?: string;
  failureCode?: FailureCode;
  createdAt: string;
  processedAt?: string;
}

@Injectable()
export class GetWagerTransactionUseCase {
  constructor(
    @Inject(WAGERING_UNIT_OF_WORK)
    private readonly uow: WageringUnitOfWorkPort,
  ) {}

  async getById(transactionId: string): Promise<WagerTransactionView> {
    const repo = this.uow.getReadRepository();
    const tx = await repo.findTransactionById(transactionId);
    if (!tx) {
      throw new EntityNotFoundError('WagerTransaction', transactionId);
    }
    return this.toView(tx);
  }

  async getByProviderExternalId(
    providerId: string,
    externalTransactionId: string,
  ): Promise<WagerTransactionView> {
    const repo = this.uow.getReadRepository();
    const tx = await repo.findTransactionByProviderExternalId(providerId, externalTransactionId);
    if (!tx) {
      throw new EntityNotFoundError(
        'WagerTransaction',
        `${providerId}:${externalTransactionId}`,
      );
    }
    return this.toView(tx);
  }

  private toView(tx: WagerTransaction): WagerTransactionView {
    return {
      transactionId: tx.id,
      providerId: tx.providerId,
      externalTransactionId: tx.externalTransactionId,
      idempotencyKey: tx.idempotencyKey,
      walletId: tx.walletId,
      playerId: tx.playerId,
      roundId: tx.roundId,
      gameId: tx.gameId,
      kind: tx.kind,
      status: tx.status,
      money: tx.money.toJSON(),
      referenceExternalTransactionId: tx.referenceExternalTransactionId,
      referenceTransactionId: tx.referenceTransactionId,
      failureCode: tx.failureCode,
      createdAt: tx.createdAt.toISOString(),
      processedAt: tx.processedAt ? tx.processedAt.toISOString() : undefined,
    };
  }
}
