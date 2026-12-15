import { formatAccountNumber } from '../account-number.js';
import type { AccountRepository, TransferRecord } from '../ports.js';

export interface TransferView {
  readonly id: string;
  readonly status: string;
  /** An ordinary payment, a refund or a reversal. */
  readonly kind: string;
  /** For a refund or a reversal: the payment it corrects. */
  readonly relatedTransferId?: string;
  readonly reason?: string;
  readonly fromAccountId: string;
  /** Public number of the recipient; absent only for provider accounts. */
  readonly toAccountNumber?: string;
  readonly amount: { readonly value: string; readonly currency: string };
  readonly createdAt: string;
}

/** The recipient's internal id never leaves the service: only its public number does. */
export const toTransferView = async (
  t: TransferRecord,
  accounts: Pick<AccountRepository, 'findById'>,
): Promise<TransferView> => {
  const to = await accounts.findById(t.toAccountId);
  return {
    id: t.id,
    status: t.status,
    kind: t.kind ?? 'payment',
    ...(t.relatedTransferId === undefined ? {} : { relatedTransferId: t.relatedTransferId }),
    ...(t.reason === undefined ? {} : { reason: t.reason }),
    fromAccountId: t.fromAccountId,
    ...(to?.number === undefined ? {} : { toAccountNumber: formatAccountNumber(to.number) }),
    amount: { value: t.amount.amount.toString(), currency: t.amount.currency },
    createdAt: t.createdAt.toISOString(),
  };
};
