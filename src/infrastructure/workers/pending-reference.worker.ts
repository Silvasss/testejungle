import {
  BeforeApplicationShutdown,
  Injectable,
  OnApplicationShutdown,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PinoLogger } from 'nestjs-pino';
import { ReprocessPendingReferencesUseCase } from '@application/use-cases/reprocess-pending-references.use-case';

@Injectable()
export class PendingReferenceWorker
  implements OnModuleInit, BeforeApplicationShutdown, OnModuleDestroy, OnApplicationShutdown
{
  private readonly pollIntervalMs: number;
  private readonly workersEnabled: boolean;
  private timer?: ReturnType<typeof setTimeout>;
  private shuttingDown = false;
  private activePromise: Promise<unknown> | null = null;

  constructor(
    private readonly reprocessUseCase: ReprocessPendingReferencesUseCase,
    private readonly configService: ConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.pollIntervalMs = this.configService.get<number>('pendingRefPollIntervalMs', 2000);
    this.workersEnabled = process.env.WORKERS_ENABLED !== 'false';
  }

  onModuleInit(): void {
    if (!this.workersEnabled) {
      return;
    }
    this.scheduleNext(this.pollIntervalMs);
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.stopWorker();
  }

  async onModuleDestroy(): Promise<void> {
    await this.stopWorker();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stopWorker();
  }

  private async stopWorker(): Promise<void> {
    this.shuttingDown = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.activePromise) {
      await this.activePromise.catch(() => undefined);
    }
  }

  private scheduleNext(delayMs: number): void {
    if (this.shuttingDown) {
      return;
    }
    this.timer = setTimeout(() => {
      void this.tick();
    }, delayMs);
  }

  private async tick(): Promise<void> {
    if (this.shuttingDown) {
      return;
    }
    try {
      this.activePromise = this.reprocessUseCase.executeBatch(25);
      await this.activePromise;
    } catch (error) {
      this.logger.error(
        { err: error instanceof Error ? error.message : String(error) },
        'PendingReferenceWorker cycle failed',
      );
    } finally {
      this.activePromise = null;
    }
    this.scheduleNext(this.pollIntervalMs);
  }
}
