import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { CreateWalletUseCase } from '@application/use-cases/create-wallet.use-case';
import { GetWalletUseCase } from '@application/use-cases/get-wallet.use-case';
import { ListWalletLedgerUseCase } from '@application/use-cases/list-wallet-ledger.use-case';
import { ReconcileWalletUseCase } from '@application/use-cases/reconcile-wallet.use-case';
import { CreateWalletDto, ListLedgerQueryDto } from './dtos/wallet.dto';

@Controller('wallets')
export class WalletsController {
  constructor(
    private readonly createWalletUseCase: CreateWalletUseCase,
    private readonly getWalletUseCase: GetWalletUseCase,
    private readonly listWalletLedgerUseCase: ListWalletLedgerUseCase,
    private readonly reconcileWalletUseCase: ReconcileWalletUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createWallet(
    @Body() dto: CreateWalletDto,
    @Headers('x-correlation-id') correlationId?: string,
  ) {
    return this.createWalletUseCase.execute({
      playerId: dto.playerId,
      initialBalance: dto.initialBalance,
      correlationId,
    });
  }

  @Get(':walletId')
  async getWallet(@Param('walletId', new ParseUUIDPipe()) walletId: string) {
    return this.getWalletUseCase.execute(walletId);
  }

  @Get(':walletId/ledger')
  async listLedger(
    @Param('walletId', new ParseUUIDPipe()) walletId: string,
    @Query() query: ListLedgerQueryDto,
  ) {
    return this.listWalletLedgerUseCase.execute({
      walletId,
      cursor: query.cursor,
      limit: query.limit,
    });
  }

  @Post(':walletId/reconciliation')
  @HttpCode(HttpStatus.OK)
  async reconcileWallet(
    @Param('walletId', new ParseUUIDPipe()) walletId: string,
    @Headers('x-correlation-id') correlationId?: string,
  ) {
    return this.reconcileWalletUseCase.execute(walletId, correlationId);
  }
}
