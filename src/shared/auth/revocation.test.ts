import { describe, expect, it } from 'vitest';
import { InMemoryRevocationStore, isRevoked } from './revocation.js';

describe('isRevoked', () => {
  it('is false when nothing was revoked', () => {
    expect(isRevoked(100, undefined)).toBe(false);
  });
  it('revokes tokens issued before and at the revocation second, not after', () => {
    expect(isRevoked(99, 100)).toBe(true);
    expect(isRevoked(100, 100)).toBe(true);
    expect(isRevoked(101, 100)).toBe(false);
  });
});

describe('InMemoryRevocationStore', () => {
  it('remembers a revocation per user', async () => {
    const store = new InMemoryRevocationStore();

    await store.revoke('alice', 100);

    expect(await store.revokedUntil('alice')).toBe(100);
    expect(await store.revokedUntil('bob')).toBeUndefined();
  });
  it('lets a later revocation win and never moves back', async () => {
    const store = new InMemoryRevocationStore();

    await store.revoke('alice', 100);
    await store.revoke('alice', 50);
    expect(await store.revokedUntil('alice')).toBe(100);
    await store.revoke('alice', 200);
    expect(await store.revokedUntil('alice')).toBe(200);
  });
});
