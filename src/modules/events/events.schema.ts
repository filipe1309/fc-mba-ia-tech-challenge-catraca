import { z } from 'zod';
import type { CreateEventInput } from './events.types.js';

export class EventValidationError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'EventValidationError';
  }
}

const inputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  startsAt: z.string().trim().min(1),
  venue: z.string().trim().min(1).max(200),
  capacity: z.string().regex(/^[1-9]\d*$/),
  price: z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/),
});

const isoDateTimeWithOffset =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))$/i;

function parseInstant(value: string): Date | undefined {
  const parts = isoDateTimeWithOffset.exec(value);
  if (!parts) return undefined;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , , , offsetHourText, offsetMinuteText] = parts;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText ?? '0');
  const offsetHour = Number(offsetHourText ?? '0');
  const offsetMinute = Number(offsetMinuteText ?? '0');
  const calendarDate = new Date(Date.UTC(year, month - 1, day));

  if (
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month - 1 ||
    calendarDate.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 14 ||
    offsetMinute > 59 ||
    (offsetHour === 14 && offsetMinute !== 0)
  ) {
    return undefined;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date;
}

function parsePriceCents(value: string): number | undefined {
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) return undefined;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  const cents = whole * 100 + fraction;
  return Number.isSafeInteger(cents) && cents <= 2_147_483_647 ? cents : undefined;
}

export function parseCreateEventInput(input: unknown, now = new Date()): CreateEventInput {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    const fields = new Set(parsed.error.issues.map((issue) => issue.path[0]));
    if (fields.has('name')) throw new EventValidationError('invalid_name');
    if (fields.has('startsAt')) throw new EventValidationError('invalid_starts_at');
    if (fields.has('venue')) throw new EventValidationError('invalid_venue');
    if (fields.has('capacity')) throw new EventValidationError('invalid_capacity');
    throw new EventValidationError('invalid_price');
  }

  const startsAt = parseInstant(parsed.data.startsAt);
  if (!startsAt) throw new EventValidationError('invalid_starts_at');
  if (startsAt.getTime() <= now.getTime()) throw new EventValidationError('starts_at_not_future');

  const capacity = Number(parsed.data.capacity);
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 2_147_483_647) {
    throw new EventValidationError('invalid_capacity');
  }

  const priceCents = parsePriceCents(parsed.data.price);
  if (priceCents === undefined || priceCents < 1) {
    throw new EventValidationError('invalid_price');
  }

  return validateCreateEventInput({
    name: parsed.data.name,
    startsAt: startsAt.toISOString(),
    venue: parsed.data.venue,
    capacity,
    priceCents,
  }, now);
}

export function validateCreateEventInput(input: CreateEventInput, now = new Date()): CreateEventInput {
  const name = input.name.trim();
  if (!name || name.length > 120) throw new EventValidationError('invalid_name');

  const venue = input.venue.trim();
  if (!venue || venue.length > 200) throw new EventValidationError('invalid_venue');

  const startsAt = parseInstant(input.startsAt);
  if (!startsAt) throw new EventValidationError('invalid_starts_at');
  if (startsAt.getTime() <= now.getTime()) throw new EventValidationError('starts_at_not_future');

  if (!Number.isSafeInteger(input.capacity) || input.capacity < 1 || input.capacity > 2_147_483_647) {
    throw new EventValidationError('invalid_capacity');
  }
  if (
    !Number.isSafeInteger(input.priceCents) ||
    input.priceCents < 1 ||
    input.priceCents > 2_147_483_647
  ) {
    throw new EventValidationError('invalid_price');
  }

  return {
    name,
    startsAt: startsAt.toISOString(),
    venue,
    capacity: input.capacity,
    priceCents: input.priceCents,
  };
}
