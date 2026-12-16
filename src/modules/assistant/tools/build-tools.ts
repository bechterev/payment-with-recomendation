import { z } from 'zod';
import type { Clock } from '../../../shared/clock.js';
import { money } from '../../../shared/money.js';
import {
  formatAccountNumber,
  type AccountService,
  type AccountView,
  type HistoryCursor,
  type HistoryItem,
  type HistoryService,
} from '../../transfers/index.js';
import type { DraftService } from '../drafts.js';
import { defineTool, type Tool } from './tool.js';

const DAY_MS = 86_400_000;
const DEFAULT_MAX_SCAN = 500;
const SCAN_PAGE = 50;

export interface ToolDeps {
  readonly accounts: AccountService;
  readonly history: HistoryService;
  readonly drafts: DraftService;
  readonly clock: Clock;
  /** Upper bound of transfers read by one spending_summary call. */
  readonly maxScan?: number;
}

const accountId = z.string().min(1).max(64);
const amountSchema = z.strictObject({
  value: z
    .string()
    .regex(/^[1-9]\d{0,17}$/, 'positive integer in minor units (cents), as a string')
    .describe('Minor units: 5.00 EUR = 500.'),
  currency: z.enum(['EUR', 'USD']),
});

const accountOut = (a: AccountView): Record<string, unknown> => ({
  id: a.id,
  kind: a.kind,
  currency: a.currency,
  ...(a.number === undefined ? {} : { number: formatAccountNumber(a.number) }),
  balance: { value: a.balance.toString(), currency: a.currency },
});
const itemOut = (i: HistoryItem): Record<string, unknown> => ({
  transferId: i.transferId,
  direction: i.direction,
  ...(i.counterpartyNumber === undefined
    ? {}
    : { counterpartyNumber: formatAccountNumber(i.counterpartyNumber) }),
  counterpartyKind: i.counterpartyKind,
  kind: i.kind,
  amount: { value: i.amount.amount.toString(), currency: i.amount.currency },
  status: i.status,
  createdAt: i.createdAt.toISOString(),
});

/** The assistant's whole toolbox. Read tools plus one that PREPARES a transfer; none moves money. */
export const buildTools = (deps: ToolDeps): Tool[] => {
  const maxScan = deps.maxScan ?? DEFAULT_MAX_SCAN;

  return [
    defineTool({
      name: 'list_accounts',
      description: "List the user's own accounts. balance.value is in minor units: 10000 = 100.00.",
      effect: 'read',
      input: z.strictObject({}),
      run: async (ctx) => ({ accounts: (await deps.accounts.list(ctx.userId)).map(accountOut) }),
    }),
    defineTool({
      name: 'get_account',
      description: "One of the user's accounts with its balance.",
      effect: 'read',
      input: z.strictObject({ accountId }),
      run: async (ctx, input) => accountOut(await deps.accounts.get(ctx.userId, input.accountId)),
    }),
    defineTool({
      name: 'list_history',
      description: "List the most recent transfers of one of the user's accounts, newest first.",
      effect: 'read',
      input: z.strictObject({
        accountId,
        limit: z.number().int().min(1).max(10).default(5),
      }),
      run: async (ctx, input) => {
        const page = await deps.history.list(ctx.userId, input.accountId, { limit: input.limit });
        return { items: page.items.map(itemOut), hasMore: page.next !== undefined };
      },
    }),
    defineTool({
      name: 'spending_summary',
      description:
        "Totals of money sent (out) and received (in) by one of the user's accounts over the last N days, computed by the server.",
      effect: 'read',
      input: z.strictObject({ accountId, days: z.number().int().min(1).max(90) }),
      run: async (ctx, input) => {
        const account = await deps.accounts.get(ctx.userId, input.accountId);
        const cutoff = deps.clock.now().getTime() - input.days * DAY_MS;
        let totalOut = 0n;
        let totalIn = 0n;
        let outCount = 0;
        let inCount = 0;
        let scanned = 0;
        let truncated = false;
        let before: HistoryCursor | undefined;
        let done = false;
        while (!done) {
          const page = await deps.history.list(ctx.userId, input.accountId, {
            limit: SCAN_PAGE,
            before,
          });
          for (const item of page.items) {
            if (item.createdAt.getTime() < cutoff) {
              done = true;
              break;
            }
            if (scanned >= maxScan) {
              truncated = true;
              done = true;
              break;
            }
            scanned += 1;
            // Refunds, reversals and chargebacks correct a payment; they are not spending or income.
            if (item.kind !== 'payment') continue;
            if (item.direction === 'out') {
              totalOut += item.amount.amount;
              outCount += 1;
            } else {
              totalIn += item.amount.amount;
              inCount += 1;
            }
          }
          before = page.next;
          if (!before) done = true;
        }
        return {
          accountId: account.id,
          currency: account.currency,
          days: input.days,
          totalOut: totalOut.toString(),
          outCount,
          totalIn: totalIn.toString(),
          inCount,
          truncated,
          note: 'Amounts are in minor units (cents).',
        };
      },
    }),
    defineTool({
      name: 'draft_transfer',
      description:
        'Prepare a transfer for the user to review. Moves no money: the user confirms it in the app.',
      effect: 'draft',
      input: z.strictObject({
        fromAccountId: accountId.describe('id from list_accounts, not the number'),
        toAccountNumber: z
          .string()
          .max(40)
          .describe('Recipient account number from the user. Never guess.'),
        amount: amountSchema,
      }),
      run: async (ctx, input) => {
        const { draft, insufficientFunds } = await deps.drafts.create(ctx.userId, {
          fromAccountId: input.fromAccountId,
          toAccountNumber: input.toAccountNumber,
          amount: money(BigInt(input.amount.value), input.amount.currency),
        });
        ctx.drafts.push(draft);
        return {
          draftId: draft.id,
          recipientAccountNumber: formatAccountNumber(draft.toAccountNumber),
          ...(draft.toHolder === undefined ? {} : { recipientName: draft.toHolder }),
          status: 'awaiting_user_confirmation',
          expiresAt: draft.expiresAt.toISOString(),
          insufficientFunds,
          note: 'Nothing has been transferred. The user must confirm the draft in the app.',
        };
      },
    }),
  ];
};
