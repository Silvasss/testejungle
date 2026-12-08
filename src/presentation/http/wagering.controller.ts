import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { GetWagerTransactionUseCase } from '@application/use-cases/get-wager-transaction.use-case';
import { ProcessWagerTransactionUseCase } from '@application/use-cases/process-wager-transaction.use-case';
import { WagerTransactionKind, WagerTransactionStatus } from '@domain/entities/wager-transaction';
import { SubmitWagerTransactionDto } from './dtos/wagering.dto';

@Controller()
export class WageringController {
  constructor(
    private readonly processWagerUseCase: ProcessWagerTransactionUseCase,
    private readonly getWagerTransactionUseCase: GetWagerTransactionUseCase,
  ) {}

  @Post('wagering/transactions')
  async submitTransaction(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Headers('x-correlation-id') correlationId: string | undefined,
    @Body() dto: SubmitWagerTransactionDto,
    @Res() res: Response,
  ) {
    if (!idempotencyKey || idempotencyKey.trim().length === 0) {
      throw new BadRequestException('Idempotency-Key header is required');
    }

    if (
      (dto.kind === WagerTransactionKind.Refund || dto.kind === WagerTransactionKind.Rollback) &&
      (!dto.referenceExternalTransactionId || dto.referenceExternalTransactionId.trim().length === 0)
    ) {
      throw new BadRequestException(
        `referenceExternalTransactionId is required for ${dto.kind} transactions`,
      );
    }

    const result = await this.processWagerUseCase.execute({
      idempotencyKey: idempotencyKey.trim(),
      providerId: dto.providerId,
      externalTransactionId: dto.externalTransactionId,
      playerId: dto.playerId,
      walletId: dto.walletId,
      roundId: dto.roundId,
      gameId: dto.gameId,
      kind: dto.kind,
      money: dto.money,
      referenceExternalTransactionId: dto.referenceExternalTransactionId,
      correlationId,
    });

    const httpStatus = this.resolveHttpStatus(result.status);
    return res.status(httpStatus).json({
      transactionId: result.transactionId,
      status: result.status,
      balance: result.balance,
      ...(result.failureCode ? { failureCode: result.failureCode } : {}),
      idempotentReplay: result.idempotentReplay,
    });
  }

  @Get('wagering/transactions/:transactionId')
  async getById(@Param('transactionId', new ParseUUIDPipe()) transactionId: string) {
    return this.getWagerTransactionUseCase.getById(transactionId);
  }

  @Get('providers/:providerId/wagering/transactions/:externalTransactionId')
  async getByProviderExternalId(
    @Param('providerId') providerId: string,
    @Param('externalTransactionId') externalTransactionId: string,
  ) {
    return this.getWagerTransactionUseCase.getByProviderExternalId(
      providerId,
      externalTransactionId,
    );
  }

  private resolveHttpStatus(status: WagerTransactionStatus): number {
    switch (status) {
      case WagerTransactionStatus.Processed:
        return HttpStatus.OK;
      case WagerTransactionStatus.PendingReference:
      case WagerTransactionStatus.Pending:
        return HttpStatus.ACCEPTED;
      case WagerTransactionStatus.Rejected:
        return HttpStatus.UNPROCESSABLE_ENTITY;
      case WagerTransactionStatus.Failed:
        return HttpStatus.SERVICE_UNAVAILABLE;
    }
  }
}
