import { Controller, Get, Inject, Param, Query, UseGuards } from '@nestjs/common';
import { CurrentUserId, FakeAuthGuard } from '../../../shared/http/fake-auth.guard.js';
import { HistoryService, type HistoryItem } from '../history-service.js';
import { encodeCursor } from './history-cursor.js';
import { accountIdSchema, historyQuerySchema, type HistoryQuery } from './schemas.js';

export interface HistoryItemResponse {
  readonly transferId: string;
  readonly direction: 'in' | 'out';
  readonly counterpartyAccountId: string;
  readonly amount: { readonly value: string; readonly currency: string };
  readonly status: string;
  readonly createdAt: string;
}
export interface HistoryResponse {
  readonly items: HistoryItemResponse[];
  /** Pass it back as ?cursor= for the next (older) page; null on the last page. */
  readonly nextCursor: string | null;
}

const toItemResponse = (i: HistoryItem): HistoryItemResponse => ({
  transferId: i.transferId,
  direction: i.direction,
  counterpartyAccountId: i.counterpartyAccountId,
  amount: { value: i.amount.amount.toString(), currency: i.amount.currency },
  status: i.status,
  createdAt: i.createdAt.toISOString(),
});

@Controller('accounts')
@UseGuards(FakeAuthGuard)
export class HistoryController {
  constructor(@Inject(HistoryService) private readonly history: HistoryService) {}

  @Get(':id/history')
  async list(
    @CurrentUserId() ownerId: string,
    @Param('id', { schema: accountIdSchema }) id: string,
    @Query({ schema: historyQuerySchema }) query: HistoryQuery,
  ): Promise<HistoryResponse> {
    const page = await this.history.list(ownerId, id, {
      limit: query.limit,
      before: query.cursor,
    });
    return {
      items: page.items.map(toItemResponse),
      nextCursor: page.next ? encodeCursor(page.next) : null,
    };
  }
}
