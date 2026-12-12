import type { Draft, DraftStore } from '../drafts.js';

export class InMemoryDraftStore implements DraftStore {
  private readonly drafts = new Map<string, Draft>();

  insert(draft: Draft): Promise<void> {
    this.drafts.set(draft.id, draft);
    return Promise.resolve();
  }
  get(id: string): Promise<Draft | undefined> {
    return Promise.resolve(this.drafts.get(id));
  }
  markConfirmed(id: string, transferId: string): Promise<void> {
    const draft = this.drafts.get(id);
    if (draft) this.drafts.set(id, { ...draft, status: 'confirmed', transferId });
    return Promise.resolve();
  }
}
