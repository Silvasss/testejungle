import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { LoggerModule } from 'nestjs-pino';
import { WAGERING_UNIT_OF_WORK } from '@application/ports/wagering-unit-of-work.port';
import { CreateWalletUseCase } from '@application/use-cases/create-wallet.use-case';
import { GetWagerTransactionUseCase } from '@application/use-cases/get-wager-transaction.use-case';
import { GetWalletUseCase } from '@application/use-cases/get-wallet.use-case';
import { ListWalletLedgerUseCase } from '@application/use-cases/list-wallet-ledger.use-case';
import { ProcessWagerTransactionUseCase } from '@application/use-cases/process-wager-transaction.use-case';
import { ReconcileWalletUseCase } from '@application/use-cases/reconcile-wallet.use-case';
import { ReprocessPendingReferencesUseCase } from '@application/use-cases/reprocess-pending-references.use-case';
import { loadAppConfig } from '@infrastructure/config/env.config';
import mikroOrmConfig from '@infrastructure/database/mikro-orm.config';
import { MikroOrmWageringUnitOfWork } from '@infrastructure/database/repositories/mikro-orm-wagering-unit-of-work';
import { SqsClientProvider } from '@infrastructure/messaging/sqs.client';
import { WagerSqsConsumer } from '@infrastructure/messaging/wager-sqs.consumer';
import { MetricsService } from '@infrastructure/observability/metrics.service';
import { OutboxPublisherWorker } from '@infrastructure/workers/outbox-publisher.worker';
import { PendingReferenceWorker } from '@infrastructure/workers/pending-reference.worker';
import { GlobalExceptionFilter } from '@presentation/http/filters/global-exception.filter';
import {
  NoopProviderIdentityAdapter,
  PROVIDER_IDENTITY_PORT,
  ProviderAuthGuard,
} from '@presentation/http/guards/provider-auth.guard';
import { HealthController } from '@presentation/http/health.controller';
import { MetricsController } from '@presentation/http/metrics.controller';
import { WageringController } from '@presentation/http/wagering.controller';
import { WalletsController } from '@presentation/http/wallets.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [loadAppConfig],
    }),
    LoggerModule.forRoot({
      pinoHttp: {
        level:
          process.env.LOG_LEVEL ??
          (process.env.NODE_ENV === 'test'
            ? 'silent'
            : process.env.NODE_ENV === 'production'
              ? 'info'
              : 'info'),
        redact: ['req.headers.authorization', 'req.body', 'res.body'],
      },
    }),
    MikroOrmModule.forRoot(mikroOrmConfig),
  ],
  controllers: [
    HealthController,
    MetricsController,
    WalletsController,
    WageringController,
  ],
  providers: [
    SqsClientProvider,
    MetricsService,
    MikroOrmWageringUnitOfWork,
    {
      provide: WAGERING_UNIT_OF_WORK,
      useExisting: MikroOrmWageringUnitOfWork,
    },
    {
      provide: PROVIDER_IDENTITY_PORT,
      useClass: NoopProviderIdentityAdapter,
    },
    CreateWalletUseCase,
    GetWalletUseCase,
    ListWalletLedgerUseCase,
    ReconcileWalletUseCase,
    GetWagerTransactionUseCase,
    ProcessWagerTransactionUseCase,
    ReprocessPendingReferencesUseCase,
    OutboxPublisherWorker,
    PendingReferenceWorker,
    WagerSqsConsumer,
    {
      provide: APP_GUARD,
      useClass: ProviderAuthGuard,
    },
    {
      provide: APP_FILTER,
      useClass: GlobalExceptionFilter,
    },
  ],
})
export class AppModule {}
