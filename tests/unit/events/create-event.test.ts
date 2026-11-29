import { describe, expect, it } from 'vitest';
import { EventValidationError, parseCreateEventInput } from '../../../src/modules/events/events.schema.js';

const now = new Date('2026-01-01T00:00:00.000Z');
const validForm = {
  name: '  Concert  ',
  startsAt: '2027-01-01T12:00:00+02:00',
  venue: '  Main Hall  ',
  capacity: '2',
  price: '10.50',
};

const expectValidationCode = (input: unknown, code: string) => {
  try {
    parseCreateEventInput(input, now);
    throw new Error(`Expected validation code ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(EventValidationError);
    expect(error).toMatchObject({ code });
  }
};

describe('event creation input', () => {
  it('trims text, normalizes offset timestamps to UTC, and converts price exactly to cents', () => {
    expect(parseCreateEventInput(validForm, now)).toEqual({
      name: 'Concert',
      startsAt: '2027-01-01T10:00:00.000Z',
      venue: 'Main Hall',
      capacity: 2,
      priceCents: 1050,
    });
  });

  it('accepts the minimum capacity and one cent without floating-point rounding', () => {
    expect(
      parseCreateEventInput({ ...validForm, capacity: '1', price: '0.01' }, now),
    ).toMatchObject({ capacity: 1, priceCents: 1 });
  });

  it('rejects empty or oversized names and venues with domain codes', () => {
    expectValidationCode({ ...validForm, name: '   ' }, 'invalid_name');
    expectValidationCode({ ...validForm, name: 'x'.repeat(121) }, 'invalid_name');
    expectValidationCode({ ...validForm, venue: '   ' }, 'invalid_venue');
    expectValidationCode({ ...validForm, venue: 'x'.repeat(201) }, 'invalid_venue');
  });

  it('rejects missing, invalid, offset-free, past, and current start times', () => {
    expectValidationCode({ ...validForm, startsAt: '' }, 'invalid_starts_at');
    expectValidationCode({ ...validForm, startsAt: '2027-01-01T12:00:00' }, 'invalid_starts_at');
    expectValidationCode({ ...validForm, startsAt: 'not-a-date' }, 'invalid_starts_at');
    expectValidationCode({ ...validForm, startsAt: '2027-02-31T12:00:00Z' }, 'invalid_starts_at');
    expectValidationCode({ ...validForm, startsAt: '2027-01-01T12:00:00+15:00' }, 'invalid_starts_at');
    expectValidationCode({ ...validForm, startsAt: '2025-12-31T23:59:59Z' }, 'starts_at_not_future');
    expectValidationCode({ ...validForm, startsAt: '2026-01-01T00:00:00Z' }, 'starts_at_not_future');
  });

  it('rejects invalid capacities and prices instead of coercing or rounding them', () => {
    expectValidationCode({ ...validForm, capacity: '0' }, 'invalid_capacity');
    expectValidationCode({ ...validForm, capacity: '-1' }, 'invalid_capacity');
    expectValidationCode({ ...validForm, capacity: '1.5' }, 'invalid_capacity');
    expectValidationCode({ ...validForm, capacity: '2147483648' }, 'invalid_capacity');
    expectValidationCode({ ...validForm, price: '0' }, 'invalid_price');
    expectValidationCode({ ...validForm, price: '-1.00' }, 'invalid_price');
    expectValidationCode({ ...validForm, price: '10.501' }, 'invalid_price');
    expectValidationCode({ ...validForm, price: '21474836.48' }, 'invalid_price');
    expectValidationCode({ ...validForm, price: 'not-money' }, 'invalid_price');
  });
});
