import { z } from 'zod';
const encoded = z.string().regex(/^[A-Za-z0-9_-]+$/);
export const ciphertextSchema = z
  .object({
    version: z.literal(1),
    iv: encoded.length(16),
    data: encoded.min(22).max(28_000_000),
  })
  .strict();
export const inboxPublicKeySchema = z
  .object({
    kty: z.literal('RSA'),
    n: encoded.length(512),
    e: z.literal('AQAB'),
    alg: z.literal('RSA-OAEP-256'),
    ext: z.boolean(),
    key_ops: z.array(z.literal('encrypt')),
  })
  .strict();

export const vaultHeaderSchema = z
  .object({
    version: z.literal(1),
    inboxPublicKey: inboxPublicKeySchema.optional(),
    salt: encoded.length(43),
    iterations: z.literal(600_000),
    wrappedKey: ciphertextSchema.extend({ data: encoded.length(64) }),
    /** Present when the payload is an encrypted chunk manifest. */
    layout: z.literal('chunks/v1').optional(),
  })
  .strict();
/** Opaque chunk ID: a keyed HMAC-SHA-256 of the chunk's plaintext. */
export const vaultChunkIdSchema = encoded.length(43);
export const vaultChunkSchema = z
  .object({ id: vaultChunkIdSchema, payload: ciphertextSchema })
  .strict();
export const VAULT_CHUNK_LIMIT = 20_000;
export const vaultManifestSchema = z
  .object({
    version: z.literal(1),
    chunkKey: encoded.length(43),
    chunks: z.array(vaultChunkIdSchema).max(VAULT_CHUNK_LIMIT),
  })
  .strict();
export const vaultSnapshotSchema = z.object({
  revision: z.number().int().nonnegative(),
  active: z.boolean(),
  header: vaultHeaderSchema,
  payload: ciphertextSchema,
});
export const vaultWriteSchema = z
  .object({
    requestId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
    header: vaultHeaderSchema,
    payload: ciphertextSchema,
    initializing: z.boolean().optional(),
    legacyFingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    /** Chunked layout: chunks the server does not hold yet, and every chunk the manifest references. */
    chunks: z.array(vaultChunkSchema).max(VAULT_CHUNK_LIMIT).optional(),
    liveChunks: z.array(vaultChunkIdSchema).max(VAULT_CHUNK_LIMIT).optional(),
  })
  .strict()
  .refine(
    (write) =>
      (write.header.layout === 'chunks/v1') ===
        (write.liveChunks !== undefined) &&
      (write.chunks === undefined || write.liveChunks !== undefined) &&
      !(write.initializing && write.header.layout),
    'Chunked vault writes must list their live chunks.',
  );
export type VaultChunk = z.infer<typeof vaultChunkSchema>;
export type VaultManifest = z.infer<typeof vaultManifestSchema>;
export type Ciphertext = z.infer<typeof ciphertextSchema>;
export type VaultHeader = z.infer<typeof vaultHeaderSchema>;
export type VaultSnapshot = z.infer<typeof vaultSnapshotSchema>;
export type VaultWrite = z.infer<typeof vaultWriteSchema>;

// Only authentication, connection capabilities and push-routing metadata stay outside the vault.
export const privateContentTables = [
  'workspaces',
  'courses',
  'categories',
  'learning_items',
  'sync_events',
  'workspace_requests',
  'workspace_conflicts',
  'ilias_integrations',
  'ilias_courses',
  'ilias_documents',
  'ilias_baselines',
  'notification_events',
  'notification_deliveries',
  'ilias_feed_sources',
  'ilias_file_inventories',
  'ilias_file_entries',
  'ilias_file_check_requests',
  'pace_history',
  'pomodoro_accounts',
  'study_intervals',
  'study_effort_samples',
  'completed_work_events',
  'pomodoro_alerts',
  'habit_accounts',
  'habits',
  'habit_completions',
  'habit_vacations',
  'habit_requests',
  'fitness_accounts',
  'fitness_requests',
] as const;
export const privateDatabaseSchema = z
  .object({
    version: z.literal(1),
    tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
  })
  .strict();
export type PrivateDatabase = z.infer<typeof privateDatabaseSchema>;
export const privateInboxSchema = z
  .object({
    id: z.string().uuid(),
    key: encoded.length(512),
    payload: ciphertextSchema,
  })
  .strict();
export type PrivateInbox = z.infer<typeof privateInboxSchema>;
export const extensionCacheKeySchema = encoded.length(43);
export const privateExtensionGrantSchema = z
  .object({
    kind: z.literal('back-on-track/private-config'),
    version: z.literal(1),
    nonce: z.string().uuid(),
    session: z.string().uuid(),
    accountId: z.string().uuid(),
    cacheKey: extensionCacheKeySchema,
    publicKey: inboxPublicKeySchema,
    database: privateDatabaseSchema,
  })
  .strict();
export const privateExtensionLockSchema = z.strictObject({
  kind: z.literal('back-on-track/private-lock'),
  accountId: z.string().uuid(),
  session: z.string().uuid(),
});
export const privateExtensionTables = [
  'ilias_integrations',
  'ilias_courses',
  'ilias_documents',
  'ilias_baselines',
  'ilias_file_inventories',
  'ilias_file_entries',
  'ilias_file_check_requests',
] as const;
