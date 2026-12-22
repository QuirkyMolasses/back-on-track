import { z } from 'zod';
import {
  VAULT_CHUNK_LIMIT,
  vaultChunkIdSchema,
  vaultWriteSchema,
} from '../../../packages/domain/src/private-vault';
import { digest } from '../../../packages/push/src/index';
import { ApiError, result, type Admin } from './env';
export async function vaultRecord(
  db: Admin,
  owner: string,
  includePayload = true,
) {
  const r = includePayload
    ? await db
        .from('private_vaults')
        .select('revision,header,payload,active')
        .eq('user_id', owner)
        .maybeSingle()
    : await db
        .from('private_vaults')
        .select('header,active')
        .eq('user_id', owner)
        .maybeSingle();
  if (r.error) throw new Error(r.error.message);
  return r.data;
}
export async function readPrivateVault(
  db: Admin,
  owner: string,
  knownRevision?: number,
  /** Newer clients need only the revision when nothing changed. */
  lean = false,
) {
  if (knownRevision !== undefined) {
    // Cheap freshness check: skip the multi-megabyte ciphertext when the
    // client already holds this exact revision.
    const r = lean
      ? await db
          .from('private_vaults')
          .select('revision,active')
          .eq('user_id', owner)
          .maybeSingle()
      : await db
          .from('private_vaults')
          .select('revision,header,active')
          .eq('user_id', owner)
          .maybeSingle();
    if (r.error) throw new Error(r.error.message);
    if (r.data && Number(r.data.revision) === knownRevision)
      return { vault: r.data, unchanged: true as const };
  }
  return { vault: await vaultRecord(db, owner) };
}
/** Returns the requested ciphertext chunks the owner holds (missing IDs are omitted). */
export async function readPrivateVaultChunks(
  db: Admin,
  owner: string,
  body: unknown,
) {
  const { ids } = z
    .object({ ids: z.array(vaultChunkIdSchema).min(1).max(VAULT_CHUNK_LIMIT) })
    .strict()
    .parse(body);
  const chunks: { id: string; payload: unknown }[] = [];
  // Bounded batches keep each query's IN list small.
  for (let start = 0; start < ids.length; start += 100) {
    const r = await db
      .from('private_vault_chunks')
      .select('id,payload')
      .eq('user_id', owner)
      .in('id', ids.slice(start, start + 100));
    if (r.error) throw new Error(r.error.message);
    chunks.push(...(r.data ?? []));
  }
  return { chunks };
}
export async function exportPrivateLegacy(db: Admin, owner: string) {
  return result(await db.rpc('private_legacy_export', { owner_id: owner }));
}
export async function writePrivateVault(
  db: Admin,
  owner: string,
  body: unknown,
) {
  const r = vaultWriteSchema.parse(body);
  const requestHash = await digest(JSON.stringify(r));
  const response = r.liveChunks
    ? await db.rpc('write_private_vault_chunks', {
        owner_id: owner,
        expected_revision: r.expectedRevision,
        new_header: r.header,
        new_payload: r.payload,
        new_chunks: r.chunks ?? [],
        live_chunks: r.liveChunks,
        request_id: r.requestId,
        request_hash: requestHash,
      })
    : await db.rpc('write_private_vault', {
        owner_id: owner,
        expected_revision: r.expectedRevision,
        new_header: r.header,
        new_payload: r.payload,
        request_id: r.requestId,
        request_hash: requestHash,
        initializing: r.initializing ?? false,
      });
  if (response.error?.message.includes('vault_chunks_missing'))
    throw new ApiError(
      409,
      'Encrypted content parts are missing on the server. Your edit remains saved locally.',
    );
  if (
    response.error &&
    /vault_revision_conflict|vault_already_active|vault_not_active/.test(
      response.error.message,
    )
  )
    throw new ApiError(
      409,
      'Encrypted content changed on another device. Your edit remains saved locally.',
    );
  if (response.error?.message.includes('vault_request_reused'))
    throw new ApiError(
      409,
      'An encrypted request ID was reused with different content.',
    );
  return result(response);
}
export async function activatePrivateVault(
  db: Admin,
  owner: string,
  revision: number,
  fingerprint: string,
) {
  const r = await db.rpc('activate_private_vault', {
    owner_id: owner,
    expected_revision: revision,
    legacy_fingerprint: fingerprint,
  });
  if (r.error?.message.includes('vault_legacy_changed'))
    throw new ApiError(
      409,
      'Your existing content changed during encryption setup. Reload its latest version and retry; the original data is intact.',
    );
  if (r.error?.message.includes('vault_revision_conflict'))
    throw new ApiError(
      409,
      'Encryption setup changed on another device. Unlock its encrypted content instead.',
    );
  return result(r);
}
