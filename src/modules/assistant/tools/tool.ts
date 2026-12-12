import { z } from 'zod';
import type { Draft } from '../drafts.js';

/**
 * What a tool may know about the caller. `userId` is set by the server from the authenticated
 * request; it is never part of a tool's input schema, so the model cannot choose or change it.
 */
export interface ToolContext {
  readonly userId: string;
  readonly signal: AbortSignal;
  /** Drafts prepared during this run. The server shows them to the user as confirmation cards. */
  readonly drafts: Draft[];
}

export type ToolOutcome =
  | { readonly ok: true; readonly output: unknown }
  | { readonly ok: false; readonly code: 'invalid_arguments'; readonly detail: string };

export interface Tool {
  readonly name: string;
  readonly description: string;
  /** `read` only reads. `draft` may prepare a transfer for the user to confirm. Nothing moves money. */
  readonly effect: 'read' | 'draft';
  readonly inputJsonSchema: Readonly<Record<string, unknown>>;
  /** Validates the raw arguments, then runs. Domain errors are thrown for the caller to translate. */
  invoke(context: ToolContext, rawArguments: unknown): Promise<ToolOutcome>;
}

interface ToolDefinition<S extends z.ZodType> {
  readonly name: string;
  readonly description: string;
  readonly effect: 'read' | 'draft';
  /** Must be a strict object: unknown fields (like `userId`) are rejected. */
  readonly input: S;
  readonly run: (context: ToolContext, input: z.output<S>) => Promise<unknown>;
}

const jsonSchemaOf = (schema: z.ZodType): Record<string, unknown> =>
  Object.fromEntries(Object.entries(z.toJSONSchema(schema)).filter(([key]) => key !== '$schema'));

export const defineTool = <S extends z.ZodType>(definition: ToolDefinition<S>): Tool => ({
  name: definition.name,
  description: definition.description,
  effect: definition.effect,
  inputJsonSchema: jsonSchemaOf(definition.input),
  invoke: async (context, rawArguments) => {
    const parsed = definition.input.safeParse(rawArguments);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ');
      return { ok: false, code: 'invalid_arguments', detail };
    }
    return { ok: true, output: await definition.run(context, parsed.data) };
  },
});
