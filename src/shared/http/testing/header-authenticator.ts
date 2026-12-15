import { isUserId, ROLES, type Role } from '../../auth/jwt.js';
import type { Authenticator } from '../auth.guard.js';

/**
 * TESTS ONLY: trusts the `x-user-id` header so that HTTP tests of business routes need no tokens.
 * It is never imported by production code (the dependency rules and the app module test keep it so);
 * the real authentication is covered by auth.guard.test.ts and the e2e checks.
 */
export const headerAuthenticator: Authenticator = (request) => {
  const value = request.headers['x-user-id'];
  if (!isUserId(value)) return undefined;
  // `x-roles: operator` grants roles in tests.
  const raw = request.headers['x-roles'];
  const roles = typeof raw === 'string' ? raw.split(',') : [];
  return { userId: value, roles: ROLES.filter((r: Role) => roles.includes(r)) };
};
