import { z } from 'zod';

/** The workspace a chat belongs to. */
export const agentScopeSchema = z.union([
  z.literal('personal'),
  /** Reaches only its own memory, nothing else of the account. */
  z.literal('external'),
  z.templateLiteral([z.enum(['project', 'course']), ':', z.uuid()]),
]);
export type AgentScope = z.infer<typeof agentScopeSchema>;
/** Where a memory can live: with a workspace, or used in all of them. */
export const memoryPlaceSchema = z.union([
  z.literal('global'),
  agentScopeSchema,
]);
export type MemoryPlace = z.infer<typeof memoryPlaceSchema>;
