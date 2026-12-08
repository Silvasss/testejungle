import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import {
  CurrencyMismatchError,
  EntityNotFoundError,
  IdempotencyConflictError,
  InvalidMoneyError,
  InvalidTransactionError,
  InvalidWalletError,
  WalletAlreadyExistsError,
} from '@domain/errors/domain.error';
import { InvalidCursorError } from '@infrastructure/database/repositories/mikro-orm-wagering-unit-of-work';

@Injectable()
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  constructor(private readonly logger: PinoLogger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const correlationId = String(
      request.headers['x-correlation-id'] ?? (request as { id?: string }).id ?? '',
    );

    const mapped = this.mapException(exception);

    if (mapped.status >= 500) {
      this.logger.error(
        {
          correlationId,
          path: request.url,
          method: request.method,
          errorCode: mapped.code,
          err: exception instanceof Error ? exception.message : String(exception),
        },
        'Transient or unhandled server error',
      );
    } else {
      this.logger.warn(
        {
          correlationId,
          path: request.url,
          method: request.method,
          statusCode: mapped.status,
          errorCode: mapped.code,
        },
        'HTTP request rejected',
      );
    }

    if (correlationId) {
      response.setHeader('X-Correlation-Id', correlationId);
    }

    response.status(mapped.status).json({
      error: mapped.code,
      message: mapped.message,
      ...(mapped.details ? { details: mapped.details } : {}),
      ...(correlationId ? { correlationId } : {}),
    });
  }

  private mapException(exception: unknown): {
    status: number;
    code: string;
    message: string;
    details?: unknown;
  } {
    if (exception instanceof EntityNotFoundError) {
      return {
        status: HttpStatus.NOT_FOUND,
        code: exception.code,
        message: exception.message,
      };
    }

    if (
      exception instanceof IdempotencyConflictError ||
      exception instanceof WalletAlreadyExistsError
    ) {
      return {
        status: HttpStatus.CONFLICT,
        code: exception.code,
        message: exception.message,
      };
    }

    if (
      exception instanceof InvalidMoneyError ||
      exception instanceof InvalidWalletError ||
      exception instanceof InvalidTransactionError ||
      exception instanceof CurrencyMismatchError
    ) {
      return {
        status: HttpStatus.BAD_REQUEST,
        code: exception.code,
        message: exception.message,
      };
    }

    if (exception instanceof InvalidCursorError) {
      return {
        status: HttpStatus.BAD_REQUEST,
        code: 'INVALID_CURSOR',
        message: exception.message,
      };
    }

    if (exception instanceof BadRequestException) {
      const res = exception.getResponse();
      const details =
        typeof res === 'object' && res !== null && 'message' in res
          ? (res as { message: unknown }).message
          : undefined;
      return {
        status: HttpStatus.BAD_REQUEST,
        code: 'VALIDATION_ERROR',
        message: 'Invalid request payload or parameters',
        details,
      };
    }

    if (exception instanceof HttpException) {
      return {
        status: exception.getStatus(),
        code: 'HTTP_ERROR',
        message: exception.message,
      };
    }

    if (isTransientDbError(exception)) {
      return {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: 'TRANSIENT_INFRASTRUCTURE_ERROR',
        message: 'Temporary concurrency or database availability error; safe to retry',
      };
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Unexpected internal server error',
    };
  }
}

function isTransientDbError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const pgCode = (error as { code?: string }).code;
  const transientCodes = new Set([
    '40001', // serialization_failure
    '40P01', // deadlock_detected
    '55P03', // lock_not_available
    '57P01', // admin_shutdown
    '57P03', // cannot_connect_now
    '53300', // too_many_connections
    '08000', // connection_exception
    '08003', // connection_does_not_exist
    '08006', // connection_failure
    'ECONNREFUSED',
    'ETIMEDOUT',
  ]);
  if (pgCode && transientCodes.has(pgCode)) {
    return true;
  }
  const msg = error instanceof Error ? error.message.toLowerCase() : '';
  return (
    msg.includes('connection terminated') ||
    msg.includes('timeout exceeded') ||
    msg.includes('econnrefused')
  );
}
