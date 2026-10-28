import { z } from 'zod';

export const popupSyncRequestSchema = z
  .object({
    kind: z.literal('back-on-track/popup-sync'),
    version: z.literal(2),
    nonce: z.string().uuid(),
    mode: z.enum(['dashboard', 'discovery', 'sync']),
    tabId: z.number().int().positive(),
  })
  .strict();
export type SyncMode = z.infer<typeof popupSyncRequestSchema>['mode'];
