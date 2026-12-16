/**
 * A copy of `value` with every object's keys in the order Postgres `jsonb`
 * returns them: shortest first, then by byte order. Charts read back from the
 * database have this order, not the one the bundled default files are written in.
 */
export function jsonbKeyOrder<T>(value: T): T {
  if (Array.isArray(value)) return value.map(jsonbKeyOrder) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.length - right.length || (left < right ? -1 : 1))
      .map(([key, item]) => [key, jsonbKeyOrder(item)])
  ) as T;
}
