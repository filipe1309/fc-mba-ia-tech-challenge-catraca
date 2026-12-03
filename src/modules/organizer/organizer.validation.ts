import { EventValidationError, parseCreateEventInput } from '../events/events.schema.js';
import type { CreateEventInput } from '../events/events.types.js';

export { EventValidationError };

export function parseEventEditInput(input: unknown, now = new Date()): CreateEventInput {
  return parseCreateEventInput(input, now);
}
