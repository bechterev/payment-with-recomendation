import type { AccountView } from '../ports.js';

export interface AccountResponse {
  readonly id: string;
  readonly kind: string;
  readonly currency: string;
  readonly balance: { readonly value: string; readonly currency: string };
  readonly createdAt: string;
}

/** Public shape of an account: never exposes ownerId. */
export const toAccountResponse = (a: AccountView): AccountResponse => ({
  id: a.id,
  kind: a.kind,
  currency: a.currency,
  balance: { value: a.balance.toString(), currency: a.currency },
  createdAt: a.createdAt.toISOString(),
});
