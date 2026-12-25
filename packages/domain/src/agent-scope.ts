import { z } from 'zod';

/** The workspace a chat belongs to. */
export const agentScopeSchema = z.union([
  z.literal('personal'),
  z.templateLiteral([z.enum(['project', 'course']), ':', z.uuid()]),
]);
export type AgentScope = z.infer<typeof agentScopeSchema>;
