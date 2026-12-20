import { z } from 'zod';

export const popupSyncRequestSchema = z
  .object({
    kind: z.literal('back-on-track/popup-sync'),
    version: z.literal(2),
    nonce: z.string().uuid(),
    mode: z.enum(['dashboard', 'discovery', 'sync']),
    tabId: z.number().int().positive().optional(),
  })
  .strict();
export type SyncMode = z.infer<typeof popupSyncRequestSchema>['mode'];

export const popupControlRequestSchema = z
  .object({
    kind: z.literal('back-on-track/popup-control'),
    version: z.literal(2),
    nonce: z.string().uuid(),
    action: z.enum([
      'status',
      'reset-pause',
      'enable-daily',
      'disable-daily',
      'check-files',
    ]),
  })
  .strict();

export const popupControlResponseSchema = z.object({
  version: z.literal(2),
  nonce: z.string().uuid(),
  ok: z.boolean(),
  running: z.boolean().optional(),
  automatic: z.boolean().optional(),
  message: z.string().nullable().optional(),
  error: z.string().optional(),
  operation: z.enum(['sync', 'files']).nullable().optional(),
  fileStatus: z.string().nullable().optional(),
  lastFileCheckSuccess: z.number().optional(),
});
