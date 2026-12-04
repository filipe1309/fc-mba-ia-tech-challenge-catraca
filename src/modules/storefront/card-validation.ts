export function isValidCardNumber(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9]{16}$/.test(value);
}