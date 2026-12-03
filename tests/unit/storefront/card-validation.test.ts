import { describe, expect, it } from 'vitest';
import { isValidCardNumber } from '../../../src/modules/storefront/card-validation.js';

describe('storefront card validation', () => {
  it.each([
    ['15 digits', '123456789012345'],
    ['17 digits', '12345678901234567'],
    ['letters', '123456789012345x'],
    ['spaces', '1234 5678 9012 3456'],
    ['punctuation', '1234-5678-9012-3456'],
    ['non-ASCII digits', '１２３４５６７８９０１２３４５６'],
  ])('rejects %s', (_description, cardNumber) => {
    expect(isValidCardNumber(cardNumber)).toBe(false);
  });

  it('accepts exactly 16 ASCII digits', () => {
    expect(isValidCardNumber('1234567890123456')).toBe(true);
  });

  it.each([undefined, null, 1234567890123456, {}, ['1234567890123456']])(
    'rejects non-string input %s',
    (cardNumber) => {
      expect(isValidCardNumber(cardNumber)).toBe(false);
    },
  );
});