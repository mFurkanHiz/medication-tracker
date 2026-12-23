import { describe, expect, it } from 'vitest';
import { quantityInputText } from './commands';
import { formatQuantity, parseQuantity, type Quantity } from './quantity';

const q = (numerator: number, denominator: number): Quantity => ({ numerator, denominator });

describe('formatQuantity', () => {
  it('uses the common glyphs', () => {
    expect(formatQuantity(q(1, 2))).toBe('½');
    expect(formatQuantity(q(15, 2))).toBe('7½');
    expect(formatQuantity(q(-3, 2))).toBe('-1½');
  });

  it('keeps a whole part apart from a plain fraction, so 7/5 does not read as 12/5', () => {
    expect(formatQuantity(q(7, 5))).toBe('1 2/5');
    expect(formatQuantity(q(9, 7))).toBe('1 2/7');
    expect(formatQuantity(q(-7, 5))).toBe('-1 2/5');
    expect(formatQuantity(q(2, 5))).toBe('2/5');
    expect(parseQuantity(formatQuantity(q(7, 5)))).toEqual(q(7, 5));
  });

  it('reduces first, so an unreduced amount is not printed as another number', () => {
    expect(formatQuantity(q(4, 2))).toBe('2');
    expect(formatQuantity(q(14, 10))).toBe('1 2/5');
  });
});

describe('the text a sheet seeds an amount field with', () => {
  it('reads back as the same amount, the glyph cases included', () => {
    for (const value of [q(1, 2), q(15, 2), q(7, 5), q(3, 4), q(20, 1)]) {
      expect(parseQuantity(quantityInputText(value))).toEqual(value);
    }
  });
});
