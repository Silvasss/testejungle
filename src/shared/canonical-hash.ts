import { createHash } from 'node:crypto';
import { Money, MoneyProps } from '@domain/value-objects/money';

export function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'boolean' || typeof value === 'number') {
    return JSON.stringify(value);
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    const entries = sortedKeys.map(
      (key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`,
    );
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(String(value));
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export interface WagerBusinessPayload {
  providerId: string;
  externalTransactionId: string;
  playerId: string;
  walletId: string;
  roundId: string;
  gameId: string;
  kind: string;
  money: MoneyProps;
  referenceExternalTransactionId?: string | null;
}

/**
 * Computes a deterministic SHA-256 hash over the canonicalized business fields
 * of a wagering transaction request. Transport metadata (headers, messageId,
 * correlationId, timestamps) are intentionally excluded.
 */
export function computeWagerPayloadHash(payload: WagerBusinessPayload): string {
  const normalizedMoney = Money.from(payload.money).toJSON();

  const canonicalObject = {
    externalTransactionId: payload.externalTransactionId.trim(),
    gameId: payload.gameId.trim(),
    kind: payload.kind.trim().toUpperCase(),
    money: {
      amount: normalizedMoney.amount,
      currency: normalizedMoney.currency,
    },
    playerId: payload.playerId.trim(),
    providerId: payload.providerId.trim(),
    referenceExternalTransactionId: payload.referenceExternalTransactionId?.trim() ?? null,
    roundId: payload.roundId.trim(),
    walletId: payload.walletId.trim(),
  };

  return sha256Hex(canonicalizeJson(canonicalObject));
}
