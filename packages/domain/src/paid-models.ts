// Models of other companies. What a model works with reaches the company
// behind it, so they are offered only to a chat whose reach holds nothing
// of the rest of the account (`mayUsePaid`): the external agent and courses.
// This one rule also decides what such a chat is given: only its own memory,
// chats and questions, no preprompt, name or mail address. The user picks the
// model; everything else about that chat is the same.
import { z } from 'zod';
import type { AgentScope } from './agent-scope';

export const mayUsePaid = (scope: AgentScope) =>
  scope === 'external' || scope.startsWith('course:');

/** How long a model may think before it answers; the user picks it too. */
export const effortSchema = z.enum(['low', 'medium', 'high']);
export type Effort = z.infer<typeof effortSchema>;

/** From tabs opened before the user picked the model: reference.models. */
export const modelsContextSchema = z.strictObject({
  current: z.string().max(200),
  /** Prices per million tokens. */
  available: z
    .array(
      z.strictObject({
        id: z.string().max(200),
        input: z.number(),
        output: z.number(),
      }),
    )
    .max(20),
  spent: z.number(),
  limit: z.number(),
  remaining: z.number().nullable(),
});
export type ModelsContext = z.infer<typeof modelsContextSchema>;

export const PAID_MODELS_NOTE =
  'reference.models shows the model at work ("local" is free) and external models you may switch to when a step clearly needs better reasoning or writing, such as a difficult argument or the final review: return "model": "id" in a reply that goes on working, and it is used from the next step. Return "model": "local" to go back, and do so as soon as the hard part is done. Take the cheapest one that is good enough; amounts are in dollars, "limit" is for this question.';
