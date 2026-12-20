import { z } from 'zod';
import {
  discoveryPageSchema,
  sourcePlanSchema,
} from '../../../packages/domain/src/material-discovery';
import {
  localClassificationSchema,
  localMaterialKindSchema,
} from '../../../packages/domain/src/local-classification';

export const localAISettingsSchema = z
  .object({
    enabled: z.boolean(),
    modelId: z.string().min(1).max(200).nullable(),
  })
  .strict();
export type LocalAISettings = z.infer<typeof localAISettingsSchema>;
export const defaultLocalAISettings: LocalAISettings = {
  enabled: false,
  modelId: null,
};
export const localAIControlSchema = z
  .object({
    kind: z.literal('back-on-track/local-ai-control'),
    version: z.literal(1),
    nonce: z.string().uuid(),
    action: z.enum(['status', 'configure', 'probe', 'retry']),
    settings: localAISettingsSchema.optional(),
  })
  .strict()
  .refine((value) =>
    value.action === 'configure'
      ? value.settings !== undefined
      : value.settings === undefined,
  );
export const modelCatalogSchema = z.array(
  z.object({
    id: z.string().min(1).max(200),
    memoryMB: z.number().optional(),
    features: z.array(z.string()).default([]),
  }),
);
export const localAIWorkSchema = z.object({
  accountId: z.string().uuid(),
  modelId: z.string(),
  courseSourceId: z.string(),
  sourceId: z.string(),
  target: z.enum(['document', 'folder']),
  title: z.string().max(300),
  folderPath: z.array(z.string().max(300)).max(20),
  inputKey: z.string().max(9000),
  result: localClassificationSchema.optional(),
  requestId: z.string().uuid().optional(),
  attempts: z.number().int().nonnegative().default(0),
  retryAt: z.number().default(0),
});
export type LocalAIWork = z.infer<typeof localAIWorkSchema>;
export const inferenceRequestSchema = z
  .object({
    kind: z.literal('back-on-track/local-ai-inference'),
    version: z.literal(1),
    nonce: z.string().uuid(),
    modelId: z.string().max(200),
    items: z
      .array(
        z
          .object({
            title: z.string().max(300),
            folderPath: z.array(z.string().max(300)).max(20),
          })
          .strict(),
      )
      .min(1)
      .max(6),
  })
  .strict();
export const inferenceResponseSchema = z.object({
  nonce: z.string().uuid(),
  ok: z.boolean(),
  kinds: z.array(localMaterialKindSchema).max(6).optional(),
  error: z.string().max(300).optional(),
});
export const sourceDiscoveryRequestSchema = z
  .object({
    kind: z.literal('back-on-track/local-ai-source-discovery'),
    version: z.literal(1),
    nonce: z.string().uuid(),
    modelId: z.string().min(1).max(200),
    page: discoveryPageSchema,
  })
  .strict();
export const sourceDiscoveryResponseSchema = z.object({
  nonce: z.string().uuid(),
  ok: z.boolean(),
  plan: sourcePlanSchema.optional(),
  error: z.string().max(300).optional(),
});
export const localAIProgressSchema = z
  .object({
    kind: z.literal('back-on-track/local-ai-progress'),
    nonce: z.string().uuid(),
    progress: z.number().min(0).max(1),
    phase: z.enum([
      'downloading',
      'loading',
      'ready',
      'classifying',
      'discovering',
    ]),
  })
  .strict();
export const localAIRuntimeSchema = z.object({
  modelId: z.string().max(200).nullable(),
  phase: z.enum([
    'idle',
    'downloading',
    'loading',
    'ready',
    'classifying',
    'discovering',
  ]),
  progress: z.number().min(0).max(1).nullable(),
});
export type LocalAIRuntime = z.infer<typeof localAIRuntimeSchema>;
export const runtimeRequestSchema = z
  .object({
    kind: z.literal('back-on-track/local-ai-runtime'),
    nonce: z.string().uuid(),
  })
  .strict();
export const modelInventorySchema = z.object({
  cachedModelIds: z.array(z.string().max(200)),
  error: z.string().optional(),
});
export const probeRequestSchema = z
  .object({
    kind: z.literal('back-on-track/local-ai-probe'),
    version: z.literal(1),
    nonce: z.string().uuid(),
  })
  .strict();
export const localAIControlResponseSchema = z.object({
  nonce: z.string().uuid(),
  ok: z.boolean(),
  error: z.string().optional(),
  settings: localAISettingsSchema.optional(),
  message: z.string().optional(),
  pending: z.number().optional(),
  runtime: localAIRuntimeSchema.optional(),
});
