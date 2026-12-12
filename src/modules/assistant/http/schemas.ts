import { z } from 'zod';

const turn = z.strictObject({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(2000),
});

export const messageSchema = z.strictObject({
  message: z.string().min(1).max(2000),
  /** Earlier turns, kept by the client. Plain text only: tool results never come from the client. */
  history: z.array(turn).max(10).default([]),
});
export type MessageBody = z.output<typeof messageSchema>;

export const draftIdSchema = z.string().min(1).max(64);
