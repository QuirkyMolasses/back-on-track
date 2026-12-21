import { z } from 'zod';

/** A connection code the website issues for one browser extension. */
export const connectionTokenSchema = z
  .string()
  .regex(/^bot_sync_[A-Za-z0-9_-]{43}$/);
/** Chrome extension IDs are 32 letters from a to p. */
export const extensionIdSchema = z.string().regex(/^[a-p]{32}$/);

/** Query parameter the extension adds when it opens the website to pair. */
export const PAIR_PARAMETER = 'pair-extension';

/**
 * The website hands a fresh connection code straight to the extension, so
 * nobody has to copy it by hand.
 */
export const extensionPairRequestSchema = z.strictObject({
  kind: z.literal('back-on-track/pair'),
  version: z.literal(1),
  nonce: z.uuid(),
  token: connectionTokenSchema,
});
export type ExtensionPairRequest = z.infer<typeof extensionPairRequestSchema>;

export const extensionPairResponseSchema = z.object({
  version: z.literal(1),
  nonce: z.uuid(),
  ok: z.boolean(),
  /** permission: the extension has not been allowed to reach the website. */
  error: z.enum(['permission', 'rejected']).optional(),
});
