// A question that is being answered, kept in the encrypted vault, so the work
// goes on after the tab was closed or the account locked.
import { z } from 'zod';
import { briefSchema } from './agent-brief';
import { agentScopeSchema } from './agent-scope';
import { LONG_DOCUMENT } from './long-document';

export const pendingWorkSchema = z.strictObject({
  /** The chat's id. */
  id: z.uuid(),
  scope: agentScopeSchema,
  /** With everything added to it. */
  question: z.string().min(1).max(20_000),
  brief: briefSchema.optional(),
  writing: z
    .strictObject({
      title: z.string().max(200),
      sections: z
        .array(
          z.strictObject({
            title: z.string().max(200),
            markdown: z.string().max(LONG_DOCUMENT.section),
          }),
        )
        .max(LONG_DOCUMENT.sections + 1),
    })
    .optional(),
  savedAt: z.iso.datetime(),
});
export type PendingWork = z.infer<typeof pendingWorkSchema>;
