import { describe, expect, it } from 'bun:test';
import { CurrencyMismatchError, InvalidMoneyError } from '@domain/errors/domain.error';
import { Money } from '@domain/value-objects/money';

describe('Money Value Object', () => {
  it('creates Money from valid decimal string and normalizes scale to 2', () => {
    const money = Money.from({ amount: '25.5', currency: 'brl' });
    expect(money.toJSON()).toEqual({ amount: '25.50', currency: 'BRL' });
    expect(money.toString()).toBe('25.50 BRL');

    const integerMoney = Money.from({ amount: '100', currency: 'BRL' });
    expect(integerMoney.toJSON()).toEqual({ amount: '100.00', currency: 'BRL' });
  });

  it('rejects negative values, -0.00, scientific notation, empty, NaN, Infinity, >2 decimals, and invalid currencies', () => {
    expect(() => Money.from({ amount: '-10.00', currency: 'BRL' })).toThrow(InvalidMoneyError);
    expect(() => Money.from({ amount: '-0.00', currency: 'BRL' })).toThrow(InvalidMoneyError);
    expect(() => Money.from({ amount: '+10.00', currency: 'BRL' })).toThrow(InvalidMoneyError);
    expect(() => Money.from({ amount: '1e5', currency: 'BRL' })).toThrow(InvalidMoneyError);
    expect(() => Money.from({ amount: '', currency: 'BRL' })).toThrow(InvalidMoneyError);
    expect(() => Money.from({ amount: '   ', currency: 'BRL' })).toThrow(InvalidMoneyError);
    expect(() => Money.from({ amount: '10.123', currency: 'BRL' })).toThrow(InvalidMoneyError);
    expect(() => Money.from({ amount: 'NaN', currency: 'BRL' })).toThrow(InvalidMoneyError);
    expect(() => Money.from({ amount: 'Infinity', currency: 'BRL' })).toThrow(InvalidMoneyError);
    expect(() => Money.from({ amount: '10.00', currency: 'BR' })).toThrow(InvalidMoneyError);
    expect(() => Money.from({ amount: '10.00', currency: '123' })).toThrow(InvalidMoneyError);
    expect(() => Money.zero('INVALID')).toThrow(InvalidMoneyError);
  });

  it('performs immutable arithmetic without floating-point precision drift', () => {
    // Classic IEEE-754 trap: 0.1 + 0.2 = 0.30000000000000004
    const a = Money.from({ amount: '0.10', currency: 'BRL' });
    const b = Money.from({ amount: '0.20', currency: 'BRL' });
    expect(a.add(b).toJSON()).toEqual({ amount: '0.30', currency: 'BRL' });

    const x = Money.from({ amount: '100.00', currency: 'BRL' });
    const y = Money.from({ amount: '25.55', currency: 'BRL' });
    expect(x.add(y).toJSON()).toEqual({ amount: '125.55', currency: 'BRL' });
    expect(x.subtract(y).toJSON()).toEqual({ amount: '74.45', currency: 'BRL' });
    // Original instances remain untouched
    expect(x.toJSON()).toEqual({ amount: '100.00', currency: 'BRL' });
    expect(y.toJSON()).toEqual({ amount: '25.55', currency: 'BRL' });
  });

  it('handles zero, negation, comparisons, and avoids -0.00', () => {
    const zero = Money.zero('BRL');
    expect(zero.isZero()).toBe(true);
    expect(zero.isPositive()).toBe(false);
    expect(zero.isNegative()).toBe(false);

    const negatedZero = zero.negate();
    expect(negatedZero.isZero()).toBe(true);
    expect(negatedZero.isNegative()).toBe(false);
    expect(negatedZero.toJSON()).toEqual({ amount: '0.00', currency: 'BRL' });

    const ten = Money.from({ amount: '10.00', currency: 'BRL' });
    const negTen = ten.negate();
    expect(negTen.isNegative()).toBe(true);
    expect(negTen.isPositive()).toBe(false);
    expect(negTen.toJSON()).toEqual({ amount: '-10.00', currency: 'BRL' });
    expect(zero.isLessThan(ten)).toBe(true);
    expect(ten.equals(Money.from({ amount: '10', currency: 'brl' }))).toBe(true);
  });

  it('rejects arithmetic and ordering comparisons across different currencies', () => {
    const brl = Money.from({ amount: '100.00', currency: 'BRL' });
    const usd = Money.from({ amount: '100.00', currency: 'USD' });

    expect(brl.equals(usd)).toBe(false);
    expect(() => brl.add(usd)).toThrow(CurrencyMismatchError);
    expect(() => brl.subtract(usd)).toThrow(CurrencyMismatchError);
    expect(() => brl.isLessThan(usd)).toThrow(CurrencyMismatchError);
  });
});
