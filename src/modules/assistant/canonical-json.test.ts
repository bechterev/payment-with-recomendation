import { describe, expect, it } from 'vitest';
import { canonicalJson } from './canonical-json.js';

describe('canonicalJson', () => {
  it('ignores key order, at any depth', () => {
    expect(canonicalJson({ a: 1, b: { c: 2, d: 3 } })).toBe(
      canonicalJson({ b: { d: 3, c: 2 }, a: 1 }),
    );
  });
  it('keeps array order significant', () => {
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });
  it('tells different values apart, including types', () => {
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: '1' }));
    expect(canonicalJson({ a: null })).not.toBe(canonicalJson({}));
    expect(canonicalJson({ a: [] })).not.toBe(canonicalJson({ a: {} }));
  });
  it('treats an undefined field like a missing one (as JSON does)', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }));
  });
  it('handles primitives and null', () => {
    expect([
      canonicalJson(null),
      canonicalJson('x'),
      canonicalJson(3),
      canonicalJson(true),
    ]).toEqual(['null', '"x"', '3', 'true']);
  });
  it('throws on input JSON cannot represent, so callers can reject it', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;

    expect(() => canonicalJson(cyclic)).toThrow();
    expect(() => canonicalJson({ a: 1n })).toThrow();
  });
});
