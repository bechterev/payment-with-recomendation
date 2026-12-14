import { formatAccountNumber } from '../account-number.js';
import type { AccountView } from '../ports.js';

export interface AccountResponse {
  readonly id: string;
  readonly kind: string;
  readonly currency: string;
  /** Public account number, in groups of four. Absent for accounts that cannot receive transfers by number. */
  readonly number?: string;
  readonly balance: { readonly value: string; readonly currency: string };
  readonly createdAt: string;
}

/** Public shape of an account: never exposes ownerId. */
export const toAccountResponse = (a: AccountView): AccountResponse => ({
  id: a.id,
  kind: a.kind,
  currency: a.currency,
  ...(a.number === undefined ? {} : { number: formatAccountNumber(a.number) }),
  balance: { value: a.balance.toString(), currency: a.currency },
  createdAt: a.createdAt.toISOString(),
});
