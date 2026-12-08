import { Type } from 'class-transformer';
import {
  IsDefined,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { WagerTransactionKind } from '@domain/entities/wager-transaction';
import { MoneyDto } from './wallet.dto';

export const EXTERNAL_WAGER_KINDS = [
  WagerTransactionKind.Bet,
  WagerTransactionKind.Win,
  WagerTransactionKind.Loss,
  WagerTransactionKind.Refund,
  WagerTransactionKind.Rollback,
] as const;

export class SubmitWagerTransactionDto {
  @IsString()
  @IsNotEmpty()
  providerId!: string;

  @IsString()
  @IsNotEmpty()
  externalTransactionId!: string;

  @IsString()
  @IsNotEmpty()
  playerId!: string;

  @IsUUID()
  walletId!: string;

  @IsString()
  @IsNotEmpty()
  roundId!: string;

  @IsString()
  @IsNotEmpty()
  gameId!: string;

  @IsString()
  @IsIn(EXTERNAL_WAGER_KINDS, {
    message: 'kind must be one of BET, WIN, LOSS, REFUND, ROLLBACK',
  })
  kind!: WagerTransactionKind;

  @IsDefined()
  @ValidateNested()
  @Type(() => MoneyDto)
  money!: MoneyDto;

  @ValidateIf(
    (o: SubmitWagerTransactionDto) =>
      o.kind === WagerTransactionKind.Refund ||
      o.kind === WagerTransactionKind.Rollback ||
      o.referenceExternalTransactionId !== undefined,
  )
  @IsString()
  @IsNotEmpty({
    message: 'referenceExternalTransactionId is required for REFUND and ROLLBACK operations',
  })
  @IsOptional()
  referenceExternalTransactionId?: string;
}
