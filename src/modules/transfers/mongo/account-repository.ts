import { MongoServerError, type Collection, type Db } from 'mongodb';
import type { Currency } from '../../../shared/money.js';
import { DuplicateAccountNumberError, DuplicateWalletError } from '../errors.js';
import type { AccountRepository, AccountView, NewAccount } from '../ports.js';
import { collectionsOf, type AccountDoc } from './collections.js';

const DUPLICATE_KEY = 11000;

const toView = (d: AccountDoc): AccountView => ({
  id: d._id,
  ownerId: d.ownerId,
  kind: d.kind,
  currency: d.currency,
  ...(d.number === undefined ? {} : { number: d.number }),
  balance: d.balance,
  createdAt: d.createdAt,
});

export class MongoAccountRepository implements AccountRepository {
  private readonly accounts: Collection<AccountDoc>;

  constructor(db: Db) {
    this.accounts = collectionsOf(db).accounts;
  }

  async insert(account: NewAccount): Promise<void> {
    try {
      await this.accounts.insertOne({
        _id: account.id,
        ownerId: account.ownerId,
        kind: account.kind,
        currency: account.currency,
        ...(account.number === undefined ? {} : { number: account.number }),
        balance: 0n,
        createdAt: account.createdAt,
      });
    } catch (error) {
      // The partial unique index (ownerId, currency) on wallets is what enforces "one wallet per currency".
      if (error instanceof MongoServerError && error.code === DUPLICATE_KEY) {
        // The two unique indexes tell themselves apart by the key that clashed.
        const key = error['keyPattern'] as Record<string, unknown> | undefined;
        throw key !== undefined && 'number' in key
          ? new DuplicateAccountNumberError()
          : new DuplicateWalletError();
      }
      throw error;
    }
  }

  async findById(id: string): Promise<AccountView | undefined> {
    const d = await this.accounts.findOne({ _id: id });
    return d ? toView(d) : undefined;
  }

  async findByNumber(number: string): Promise<AccountView | undefined> {
    const d = await this.accounts.findOne({ number });
    return d ? toView(d) : undefined;
  }

  async findWallet(ownerId: string, currency: Currency): Promise<AccountView | undefined> {
    const d = await this.accounts.findOne({ ownerId, currency, kind: 'wallet' });
    return d ? toView(d) : undefined;
  }

  async listByOwner(ownerId: string): Promise<AccountView[]> {
    const docs = await this.accounts.find({ ownerId }).sort({ createdAt: 1, _id: 1 }).toArray();
    return docs.map(toView);
  }
}
