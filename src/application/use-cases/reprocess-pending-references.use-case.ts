import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PinoLogger } from 'nestjs-pino';
import { v7 as uuidv7 } from 'uuid';
import {
  WAGERING_UNIT_OF_WORK,
  type WageringUnitOfWorkPort,
} from '@application/ports/wagering-unit-of-work.port';
import { evaluateAndApplyWagerTransaction } from '@application/services/wager-rule-evaluator';
import { WagerTransactionStatus } from '@domain/entities/wager-transaction';
import { MetricsService } from '@infrastructure/observability/metrics.service';

const DEFAULT_BASE_PENDING_REF_DELAY_MS = 500;
const DEFAULT_MAX_PENDING_REF_DELAY_MS = 30_000;

export interface ReprocessBatchResult {
  checked: number;
  resolvedProcessed: number;
  resolvedRejected: number;
  rescheduled: number;
}

@Injectable()
export class ReprocessPendingReferencesUseCase {
  private readonly maxPendingRefAttempts: number;

  constructor(
    @Inject(WAGERING_UNIT_OF_WORK)
    private readonly uow: WageringUnitOfWorkPort,
    private readonly configService: ConfigService,
    private readonly metricsService: MetricsService,
    private readonly logger: PinoLogger,
  ) {
    this.maxPendingRefAttempts = this.configService.get<number>('pendingRefMaxAttempts', 10);
  }

  async executeBatch(batchSize: number = 25): Promise<ReprocessBatchResult> {
    const now = new Date();
    const readRepo = this.uow.getReadRepository();
    const candidates = await readRepo.findDuePendingReferenceCandidates(now, batchSize);

    const summary: ReprocessBatchResult = {
      checked: candidates.length,
      resolvedProcessed: 0,
      resolvedRejected: 0,
      rescheduled: 0,
    };

    if (candidates.length === 0) {
      return summary;
    }

    const baseDelayMs = Number.parseInt(
      process.env.PENDING_REF_BASE_DELAY_MS ?? String(DEFAULT_BASE_PENDING_REF_DELAY_MS),
      10,
    );
    const maxAttempts = Number.parseInt(
      process.env.PENDING_REF_MAX_ATTEMPTS ?? String(this.maxPendingRefAttempts),
      10,
    );

    for (const candidate of candidates) {
      const correlationId = uuidv7();
      const outcomeStatus = await this.uow.executeInTransaction(async (repo) => {
        // Maintain global lock acquisition order: Wallet FOR UPDATE -> WagerTransaction FOR UPDATE
        const wallet = await repo.findWalletById(candidate.walletId, { forUpdate: true });
        if (!wallet) {
          return null;
        }

        const tx = await repo.findTransactionById(candidate.id, { forUpdate: true });
        if (!tx || tx.status !== WagerTransactionStatus.PendingReference) {
          return null;
        }

        const checkNow = new Date();
        if (tx.nextRetryAt && tx.nextRetryAt.getTime() > checkNow.getTime()) {
          return null;
        }

        this.metricsService.retriesTotal.inc({ worker: 'pending_reference' });

        const outcome = await evaluateAndApplyWagerTransaction(tx, wallet, repo, {
          correlationId,
          now: checkNow,
          maxPendingRefAttempts: maxAttempts,
          basePendingRefDelayMs: baseDelayMs,
          maxPendingRefDelayMs: DEFAULT_MAX_PENDING_REF_DELAY_MS,
          isReprocessingPendingRef: true,
        });

        this.logger.info(
          {
            correlationId,
            transactionId: tx.id,
            walletId: tx.walletId,
            providerId: tx.providerId,
            kind: tx.kind,
            status: outcome.status,
            failureCode: outcome.failureCode,
            retryCount: tx.retryCount,
          },
          'Reprocessed pending-reference transaction',
        );

        return { kind: tx.kind, status: outcome.status };
      });

      if (!outcomeStatus) {
        continue;
      }

      if (outcomeStatus.status === WagerTransactionStatus.Processed) {
        summary.resolvedProcessed += 1;
        this.metricsService.transactionsTotal.inc({
          kind: outcomeStatus.kind,
          status: WagerTransactionStatus.Processed,
        });
      } else if (outcomeStatus.status === WagerTransactionStatus.Rejected) {
        summary.resolvedRejected += 1;
        this.metricsService.transactionsTotal.inc({
          kind: outcomeStatus.kind,
          status: WagerTransactionStatus.Rejected,
        });
      } else {
        summary.rescheduled += 1;
      }
    }

    return summary;
  }
}
