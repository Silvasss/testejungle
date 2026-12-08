import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { v7 as uuidv7 } from 'uuid';
import {
  WAGERING_UNIT_OF_WORK,
  type WageringUnitOfWorkPort,
} from '@application/ports/wagering-unit-of-work.port';
import { OutboxMessage } from '@domain/entities/outbox-message';
import { WagerTransaction } from '@domain/entities/wager-transaction';
import { Wallet } from '@domain/entities/wallet';
import { LedgerDirection, WalletLedgerEntry } from '@domain/entities/wallet-ledger-entry';
import { WalletBalanceChanged } from '@domain/events/integration-event';
import { Money, MoneyProps } from '@domain/value-objects/money';
import { MetricsService } from '@infrastructure/observability/metrics.service';
import { canonicalizeJson, sha256Hex } from '@shared/canonical-hash';

export interface CreateWalletInput {
  playerId: string;
  initialBalance: MoneyProps;
  correlationId?: string;
}

export interface CreateWalletOutput {
  id: string;
  playerId: string;
  balance: MoneyProps;
  version: number;
}

@Injectable()
export class CreateWalletUseCase {
  constructor(
    @Inject(WAGERING_UNIT_OF_WORK)
    private readonly uow: WageringUnitOfWorkPort,
    private readonly metricsService: MetricsService,
    private readonly logger: PinoLogger,
  ) {}

  async execute(input: CreateWalletInput): Promise<CreateWalletOutput> {
    const initialMoney = Money.from(input.initialBalance);
    const walletId = uuidv7();
    const now = new Date();
    const correlationId = input.correlationId ?? uuidv7();

    const wallet = Wallet.open({
      id: walletId,
      playerId: input.playerId,
      initialBalance: initialMoney,
      createdAt: now,
    });

    await this.uow.executeInTransaction(async (repo) => {
      await repo.insertWallet(wallet);

      if (initialMoney.isPositive()) {
        const openingPayloadHash = sha256Hex(
          canonicalizeJson({
            kind: 'OPENING',
            money: initialMoney.toJSON(),
            playerId: wallet.playerId,
            walletId: wallet.id,
          }),
        );

        const openingTx = WagerTransaction.createOpening({
          id: uuidv7(),
          walletId: wallet.id,
          playerId: wallet.playerId,
          money: initialMoney,
          payloadHash: openingPayloadHash,
          createdAt: now,
        });

        await repo.tryInsertTransaction(openingTx);

        const openingEntry = WalletLedgerEntry.create({
          id: uuidv7(),
          walletId: wallet.id,
          transactionId: openingTx.id,
          direction: LedgerDirection.Credit,
          money: initialMoney,
          balanceBefore: Money.zero(wallet.currency),
          balanceAfter: initialMoney,
          createdAt: now,
        });

        await repo.insertLedgerEntry(openingEntry);

        const balanceEvent = WalletBalanceChanged.from(wallet, openingEntry, {
          eventId: uuidv7(),
          correlationId,
          occurredAt: now,
        });

        await repo.insertOutboxMessages([OutboxMessage.enqueue(balanceEvent)]);
        this.metricsService.transactionsTotal.inc({ kind: 'OPENING', status: 'PROCESSED' });
      }
    });

    this.logger.info(
      {
        correlationId,
        walletId: wallet.id,
        playerId: wallet.playerId,
        currency: wallet.currency,
      },
      'Wallet created',
    );

    return {
      id: wallet.id,
      playerId: wallet.playerId,
      balance: wallet.balance.toJSON(),
      version: wallet.version,
    };
  }
}
