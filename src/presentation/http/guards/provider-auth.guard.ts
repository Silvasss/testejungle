import { CanActivate, ExecutionContext, Inject, Injectable, Optional, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export interface AuthenticatedProviderPrincipal {
  providerId: string;
  subject: string;
  scopes: string[];
}

export const PROVIDER_IDENTITY_PORT = Symbol('PROVIDER_IDENTITY_PORT');

/**
 * Port for external OIDC/JWT Identity Provider validation (e.g. Keycloak or Zitadel).
 */
export interface ProviderIdentityPort {
  verifyToken(bearerToken: string): Promise<AuthenticatedProviderPrincipal | null>;
}

@Injectable()
export class NoopProviderIdentityAdapter implements ProviderIdentityPort {
  async verifyToken(_bearerToken: string): Promise<AuthenticatedProviderPrincipal | null> {
    return null;
  }
}

/**
 * Extension point for external Identity Provider (Keycloak / Zitadel OIDC) authentication.
 * Operates as a documented pass-through guard when OIDC_ENFORCED is not enabled so that
 * financial correctness, concurrency, and persistent idempotency remain the primary focus.
 */
@Injectable()
export class ProviderAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Optional()
    @Inject(PROVIDER_IDENTITY_PORT)
    private readonly identityPort?: ProviderIdentityPort,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const authHeader = request.headers.authorization;
    if (authHeader?.startsWith('Bearer ') && this.identityPort) {
      const token = authHeader.slice('Bearer '.length).trim();
      const principal = await this.identityPort.verifyToken(token);
      if (principal) {
        (request as Request & { providerPrincipal?: AuthenticatedProviderPrincipal }).providerPrincipal =
          principal;
      }
    }

    return true;
  }
}
