const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, inner]) => [key, sortKeys(inner)]),
    );
  }
  return value;
};

/**
 * Stable JSON text of a value: object keys are sorted at every depth, so two calls that differ only
 * in key order compare equal. Throws for anything JSON cannot represent (cycles, bigint, undefined).
 */
export const canonicalJson = (value: unknown): string => {
  const text = JSON.stringify(sortKeys(value)) as string | undefined;
  if (text === undefined) throw new TypeError('value is not representable as JSON');
  return text;
};
