import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { EntityManager } from '@mikro-orm/postgresql';
import type { Response } from 'express';
import { SqsClientProvider } from '@infrastructure/messaging/sqs.client';
import { Public } from './guards/provider-auth.guard';

@Controller('health')
export class HealthController {
  constructor(
    private readonly em: EntityManager,
    private readonly sqsProvider: SqsClientProvider,
  ) {}

  @Public()
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  async ready(@Res() res: Response) {
    let dbOk = false;
    try {
      await this.em.getConnection().execute('SELECT 1');
      dbOk = true;
    } catch {
      dbOk = false;
    }

    const sqsOk = await this.sqsProvider.isReachable();
    const isReady = dbOk && sqsOk;

    return res.status(isReady ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE).json({
      status: isReady ? 'ready' : 'not_ready',
      checks: {
        postgres: dbOk ? 'up' : 'down',
        sqs: sqsOk ? 'up' : 'down',
      },
    });
  }
}
