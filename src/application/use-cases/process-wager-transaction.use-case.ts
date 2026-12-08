import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PinoLogger } from 'nestjs-pino';
import { v7 as uuidv7 } from 'uuid';
import {
  WAGERING_UNIT_OF_WORK,
  type WageringTransactionalRepository,
  type WageringUnitOfWorkPort,
} from '@application/ports/wagering-unit-of-work.port';
import { evaluateAndApplyWagerTransaction } from '@application/services/wager-rule-evaluator';
import { InboxMessage } from '@domain/entities/inbox-message';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '@domain/entities/wager-transaction';
import {
  EntityNotFoundError,
  FailureCode,
  IdempotencyConflictError,
} from '@domain/errors/domain.error';
import { Money, MoneyProps } from '@domain/value-objects/money';
import { MetricsService } from '@infrastructure/observability/metrics.service';
import { computeWagerPayloadHash } from '@shared/canonical-hash';

export interface InboxContext {
  consumerName: string;
  messageId: string;
  messagePayloadHash: string;
}

export interface ProcessWagerTransactionInput {
  idempotencyKey: string;
  providerId: string;
  externalTransactionId: string;
  playerId: string;
  walletId: string;
  roundId: string;
  gameId: string;
  kind: WagerTransactionKind;
  money: MoneyProps;
  referenceExternalTransactionId?: string;
  correlationId?: string;
  inbox?: InboxContext;
}

export interface ProcessWagerTransactionOutput {
  transactionId: string;
  status: WagerTransactionStatus;
  balance: MoneyProps;
  failureCode?: FailureCode;
  idempotentReplay: boolean;
  deduplicatedByInbox?: boolean;
}

const DEFAULT_BASE_PENDING_REF_DELAY_MS = 500;
const DEFAULT_MAX_PENDING_REF_DELAY_MS = 30_000;

@Injectable()
export class ProcessWagerTransactionUseCase {
  private readonly maxPendingRefAttempts: number;
  private readonly basePendingRefDelayMs: number;

  constructor(
    @Inject(WAGERING_UNIT_OF_WORK)
    private readonly uow: WageringUnitOfWorkPort,
    private readonly configService: ConfigService,
    private readonly metricsService: MetricsService,
    private readonly logger: PinoLogger,
  ) {
    this.maxPendingRefAttempts = this.configService.get<number>('pendingRefMaxAttempts', 10);
    this.basePendingRefDelayMs = Number.parseInt(
      process.env.PENDING_REF_BASE_DELAY_MS ?? String(DEFAULT_BASE_PENDING_REF_DELAY_MS),
      10,
    );
  }

  async execute(input: ProcessWagerTransactionInput): Promise<ProcessWagerTransactionOutput> {
    const startHr = process.hrtime.bigint();
    const correlationId = input.correlationId ?? uuidv7();
    const idempotencyKey = input.idempotencyKey?.trim();
    if (!idempotencyKey) {
      throw new IdempotencyConflictError('', 'Idempotency-Key is required');
    }

    const money = Money.from(input.money);
    const payloadHash = computeWagerPayloadHash({
      providerId: input.providerId,
      externalTransactionId: input.externalTransactionId,
      playerId: input.playerId,
      walletId: input.walletId,
      roundId: input.roundId,
      gameId: input.gameId,
      kind: input.kind,
      money: money.toJSON(),
      referenceExternalTransactionId: input.referenceExternalTransactionId,
    });

    const now = new Date();
    const candidateTx = WagerTransaction.create({
      id: uuidv7(),
      providerId: input.providerId,
      externalTransactionId: input.externalTransactionId,
      idempotencyKey,
      payloadHash,
      walletId: input.walletId,
      playerId: input.playerId,
      roundId: input.roundId,
      gameId: input.gameId,
      kind: input.kind,
      money,
      referenceExternalTransactionId: input.referenceExternalTransactionId,
      createdAt: now,
    });

    const result = await this.uow.executeInTransaction(async (repo) => {
      if (input.inbox) {
        const inboxMsg = InboxMessage.receive({
          consumerName: input.inbox.consumerName,
          messageId: input.inbox.messageId,
          payloadHash: input.inbox.messagePayloadHash,
          receivedAt: now,
        });
        inboxMsg.markProcessed(now);

        const { inserted: inboxInserted } = await repo.tryInsertInboxMessage(inboxMsg);
        if (!inboxInserted) {
          this.metricsService.duplicatesDetectedTotal.inc({ source: 'sqs_inbox' });
          const existingTx = await repo.findTransactionByIdempotencyKey(idempotencyKey);
          if (existingTx) {
            const replayBalance = await this.resolveCurrentBalance(existingTx, repo);
            return {
              transactionId: existingTx.id,
              status: existingTx.status,
              balance: replayBalance,
              failureCode: existingTx.failureCode,
              idempotentReplay: true,
              deduplicatedByInbox: true,
            };
          }
          return {
            transactionId: 'inbox-deduplicated',
            status: WagerTransactionStatus.Processed,
            balance: money.toJSON(),
            idempotentReplay: true,
            deduplicatedByInbox: true,
          };
        }
      }

      const preExisting = await this.checkExistingIdempotency(
        repo,
        idempotencyKey,
        input.providerId,
        input.externalTransactionId,
        payloadHash,
      );
      if (preExisting) {
        return preExisting;
      }

      const wallet = await repo.findWalletById(candidateTx.walletId, { forUpdate: true });
      if (!wallet) {
        throw new EntityNotFoundError('Wallet', candidateTx.walletId);
      }

      const { inserted } = await repo.tryInsertTransaction(candidateTx);
      if (!inserted) {
        const postLockExisting = await this.checkExistingIdempotency(
          repo,
          idempotencyKey,
          input.providerId,
          input.externalTransactionId,
          payloadHash,
        );
        if (postLockExisting) {
          return postLockExisting;
        }
        throw new IdempotencyConflictError(idempotencyKey);
      }

      const outcome = await evaluateAndApplyWagerTransaction(candidateTx, wallet, repo, {
        correlationId,
        causationId: input.inbox?.messageId,
        now,
        maxPendingRefAttempts: this.maxPendingRefAttempts,
        basePendingRefDelayMs: this.basePendingRefDelayMs,
        maxPendingRefDelayMs: DEFAULT_MAX_PENDING_REF_DELAY_MS,
        isReprocessingPendingRef: false,
      });

      return {
        transactionId: candidateTx.id,
        status: outcome.status,
        balance: wallet.balance.toJSON(),
        failureCode: outcome.failureCode,
        idempotentReplay: false,
      };
    });

    const elapsedSeconds = Number(process.hrtime.bigint() - startHr) / 1e9;
    this.metricsService.transactionDurationSeconds.observe(
      { kind: input.kind, status: result.status },
      elapsedSeconds,
    );

    if (!result.idempotentReplay) {
      this.metricsService.transactionsTotal.inc({
        kind: input.kind,
        status: result.status,
      });
    }

    this.logger.info(
      {
        correlationId,
        messageId: input.inbox?.messageId,
        transactionId: result.transactionId,
        walletId: input.walletId,
        providerId: input.providerId,
        kind: input.kind,
        status: result.status,
        failureCode: result.failureCode,
      },
      'Wagering transaction processed',
    );

    return result;
  }

  private async checkExistingIdempotency(
    repo: WageringTransactionalRepository,
    idempotencyKey: string,
    providerId: string,
    externalTransactionId: string,
    payloadHash: string,
  ): Promise<ProcessWagerTransactionOutput | null> {
    const existingByKey = await repo.findTransactionByIdempotencyKey(idempotencyKey);
    if (existingByKey) {
      if (!existingByKey.matchesPayload(payloadHash)) {
        throw new IdempotencyConflictError(idempotencyKey);
      }

      this.metricsService.duplicatesDetectedTotal.inc({ source: 'idempotency_key' });
      const balance = await this.resolveCurrentBalance(existingByKey, repo);
      return {
        transactionId: existingByKey.id,
        status: existingByKey.status,
        balance,
        failureCode: existingByKey.failureCode,
        idempotentReplay: true,
      };
    }

    const existingByExternal = await repo.findTransactionByProviderExternalId(
      providerId,
      externalTransactionId,
    );
    if (existingByExternal) {
      if (existingByExternal.idempotencyKey === idempotencyKey) {
        if (!existingByExternal.matchesPayload(payloadHash)) {
          throw new IdempotencyConflictError(idempotencyKey);
        }
        this.metricsService.duplicatesDetectedTotal.inc({ source: 'idempotency_key' });
        const balance = await this.resolveCurrentBalance(existingByExternal, repo);
        return {
          transactionId: existingByExternal.id,
          status: existingByExternal.status,
          balance,
          failureCode: existingByExternal.failureCode,
          idempotentReplay: true,
        };
      }

      throw new IdempotencyConflictError(
        idempotencyKey,
        `External transaction "${providerId}:${externalTransactionId}" was already submitted under a different Idempotency-Key`,
      );
    }

    return null;
  }

  private async resolveCurrentBalance(
    tx: WagerTransaction,
    repo: WageringTransactionalRepository,
  ): Promise<MoneyProps> {
    const wallet = await repo.findWalletById(tx.walletId);
    if (wallet) {
      return wallet.balance.toJSON();
    }
    return Money.zero(tx.money.currency).toJSON();
  }
}
