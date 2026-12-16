import type { Collection, Db } from 'mongodb';
import type { Currency } from '../../../shared/money.js';

export interface DraftDoc {
  _id: string;
  userId: string;
  fromAccountId: string;
  toAccountId: string;
  /** Absent on drafts stored before public numbers existed (they expire within minutes). */
  toAccountNumber?: string;
  toHolder?: string;
  amount: bigint;
  currency: Currency;
  status: 'pending' | 'confirmed';
  transferId?: string;
  createdAt: Date;
  expiresAt: Date;
  /** Documents are deleted after this moment (a TTL index), long after the draft stops being usable. */
  purgeAt: Date;
}

export interface CounterDoc {
  _id: string;
  value: number;
  expiresAt: Date;
}

export interface AssistantCollections {
  readonly drafts: Collection<DraftDoc>;
  readonly counters: Collection<CounterDoc>;
}

export const assistantCollectionsOf = (db: Db): AssistantCollections => ({
  drafts: db.collection<DraftDoc>('assistant_drafts'),
  counters: db.collection<CounterDoc>('assistant_counters'),
});
