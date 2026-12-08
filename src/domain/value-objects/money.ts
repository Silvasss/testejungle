import Decimal from 'decimal.js';
import { CurrencyMismatchError, InvalidMoneyError } from '../errors/domain.error';

export interface MoneyProps {
  amount: string;
  currency: string;
}

const VALID_INPUT_DECIMAL_REGEX = /^\d+(?:\.\d{1,2})?$/;
const VALID_PERSISTED_DECIMAL_REGEX = /^-?\d+(?:\.\d{1,2})?$/;
const VALID_CURRENCY_REGEX = /^[A-Z]{3}$/;

export class Money {
  private constructor(
    private readonly value: Decimal,
    public readonly currency: string,
  ) {}

  static from(props: MoneyProps): Money {
    if (!props || typeof props.amount !== 'string' || typeof props.currency !== 'string') {
      throw new InvalidMoneyError('Money amount and currency must be strings');
    }

    const currency = props.currency.trim().toUpperCase();
    if (!VALID_CURRENCY_REGEX.test(currency)) {
      throw new InvalidMoneyError(`Invalid ISO-4217 currency: "${props.currency}"`);
    }

    const rawAmount = props.amount.trim();
    if (rawAmount.length === 0 || !VALID_INPUT_DECIMAL_REGEX.test(rawAmount)) {
      throw new InvalidMoneyError(
        `Invalid decimal amount: "${props.amount}". Expected non-negative decimal string with up to 2 decimal places`,
      );
    }

    const parsed = new Decimal(rawAmount);
    if (!parsed.isFinite()) {
      throw new InvalidMoneyError(`Amount is not finite: "${props.amount}"`);
    }

    if (parsed.isNegative()) {
      throw new InvalidMoneyError(`Negative amount is not allowed in Money.from: "${props.amount}"`);
    }

    const normalized = parsed.isZero() ? new Decimal(0) : parsed.toDecimalPlaces(2);
    return new Money(normalized, currency);
  }

  static rehydrate(props: MoneyProps): Money {
    if (!props || typeof props.amount !== 'string' || typeof props.currency !== 'string') {
      throw new InvalidMoneyError('Money rehydration requires string amount and currency');
    }
    const currency = props.currency.trim().toUpperCase();
    const rawAmount = props.amount.trim();
    if (!VALID_CURRENCY_REGEX.test(currency) || !VALID_PERSISTED_DECIMAL_REGEX.test(rawAmount)) {
      throw new InvalidMoneyError(`Corrupted persisted money representation: "${rawAmount} ${currency}"`);
    }
    const parsed = new Decimal(rawAmount);
    const normalized = parsed.isZero() ? new Decimal(0) : parsed.toDecimalPlaces(2);
    return new Money(normalized, currency);
  }

  static zero(currency: string): Money {
    const normalized = currency?.trim().toUpperCase() ?? '';
    if (!VALID_CURRENCY_REGEX.test(normalized)) {
      throw new InvalidMoneyError(`Invalid ISO-4217 currency: "${currency}"`);
    }
    return new Money(new Decimal(0), normalized);
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    const sum = this.value.plus(other.value);
    return new Money(sum.isZero() ? new Decimal(0) : sum.toDecimalPlaces(2), this.currency);
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    const diff = this.value.minus(other.value);
    return new Money(diff.isZero() ? new Decimal(0) : diff.toDecimalPlaces(2), this.currency);
  }

  negate(): Money {
    if (this.value.isZero()) {
      return new Money(new Decimal(0), this.currency);
    }
    return new Money(this.value.negated().toDecimalPlaces(2), this.currency);
  }

  isZero(): boolean {
    return this.value.isZero();
  }

  isPositive(): boolean {
    return this.value.greaterThan(0);
  }

  isNegative(): boolean {
    return this.value.lessThan(0);
  }

  isLessThan(other: Money): boolean {
    this.assertSameCurrency(other);
    return this.value.lessThan(other.value);
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.value.equals(other.value);
  }

  toJSON(): MoneyProps {
    return {
      amount: this.value.isZero() ? '0.00' : this.value.toFixed(2),
      currency: this.currency,
    };
  }

  toString(): string {
    const formatted = this.value.isZero() ? '0.00' : this.value.toFixed(2);
    return `${formatted} ${this.currency}`;
  }

  private assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) {
      throw new CurrencyMismatchError(this.currency, other.currency);
    }
  }
}
