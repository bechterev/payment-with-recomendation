import type { Clock } from '../../shared/clock.js';
import type { Currency } from '../../shared/money.js';
import { randomAccountNumber } from './account-number.js';
import {
  AccountNotFoundError,
  DuplicateAccountNumberError,
  DuplicateWalletError,
} from './errors.js';
import type { AccountRepository, AccountView } from './ports.js';

export interface AccountServiceDeps {
  readonly accounts: AccountRepository;
  readonly clock: Clock;
  readonly newId: () => string;
  /** Draws a public account number. Defaults to a random one with check digits. */
  readonly newNumber?: () => string;
}

/** Numbers are random over ~9e9 values, so a clash is rare; a handful of retries is plenty. */
const NUMBER_ATTEMPTS = 5;

export class AccountService {
  constructor(private readonly deps: AccountServiceDeps) {}

  /** One wallet per owner and currency, so opening is naturally idempotent. */
  async openWallet(
    ownerId: string,
    currency: Currency,
  ): Promise<{ account: AccountView; created: boolean }> {
    const { accounts, clock, newId } = this.deps;
    const existing = await accounts.findWallet(ownerId, currency);
    if (existing) return { account: existing, created: false };

    for (let attempt = 1; ; attempt += 1) {
      const account: AccountView = {
        id: newId(),
        ownerId,
        kind: 'wallet',
        currency,
        number: (this.deps.newNumber ?? randomAccountNumber)(),
        balance: 0n,
        createdAt: clock.now(),
      };
      try {
        await accounts.insert(account);
        return { account, created: true };
      } catch (error) {
        if (error instanceof DuplicateAccountNumberError && attempt < NUMBER_ATTEMPTS) continue;
        if (!(error instanceof DuplicateWalletError)) throw error;
        // A concurrent request opened it first: return that wallet.
        const winner = await accounts.findWallet(ownerId, currency);
        if (!winner) throw error;
        return { account: winner, created: false };
      }
    }
  }

  /** Same error for "missing" and "not yours": other users' accounts are never revealed. */
  async get(ownerId: string, accountId: string): Promise<AccountView> {
    const account = await this.deps.accounts.findById(accountId);
    if (account?.ownerId !== ownerId) throw new AccountNotFoundError(accountId);
    return account;
  }

  async list(ownerId: string): Promise<AccountView[]> {
    const accounts = await this.deps.accounts.listByOwner(ownerId);
    return accounts.sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
    );
  }
}
