// Chunked encrypted vault layout.
//
// The serialized account database is split with content-defined chunking, so
// an edit changes only the one or two chunks around it, and only those are
// uploaded. Security properties match the single-ciphertext layout:
// - Each chunk is AES-GCM encrypted with the content key; its AAD binds the
//   account and chunk ID.
// - A chunk ID is HMAC-SHA-256 of the chunk plaintext under a secret chunk
//   key, so IDs are opaque to the server, and every decrypted chunk is checked
//   against its ID.
// - The ordered chunk list lives in an encrypted manifest bound to the account
//   and vault revision (purpose "manifest"), so the server cannot swap,
//   reorder, drop or roll back chunks without detection.
// - Chunk boundaries come from a gear table derived from the secret chunk key,
//   so boundary positions do not follow a public function of the content.
import {
  vaultManifestSchema,
  type Ciphertext,
  type VaultChunk,
} from './private-vault';
import {
  decryptVault,
  decryptVaultChunk,
  encryptVault,
  encryptVaultChunk,
  vaultDecode,
  vaultEncode,
} from './vault-crypto';

const MIN_CHUNK = 8 * 1024;
const MAX_CHUNK = 128 * 1024;
// Top 15 bits of the gear hash (they cover a 32-byte window): ~32 KiB average.
const BOUNDARY_MASK = 0xfffe0000;
const encoder = new TextEncoder();

export function createChunkKey() {
  return vaultEncode(crypto.getRandomValues(new Uint8Array(32)));
}

const hmacKeys = new Map<string, Promise<CryptoKey>>();
function hmacKey(chunkKey: string) {
  let key = hmacKeys.get(chunkKey);
  if (!key) {
    key = crypto.subtle.importKey(
      'raw',
      vaultDecode(chunkKey),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    hmacKeys.set(chunkKey, key);
  }
  return key;
}

const gearTables = new Map<string, Promise<Uint32Array>>();
function gearTable(chunkKey: string) {
  let table = gearTables.get(chunkKey);
  if (!table) {
    table = (async () => {
      const key = await hmacKey(chunkKey);
      const words = new Uint32Array(256);
      for (let block = 0; block < 32; block++) {
        const digest = await crypto.subtle.sign(
          'HMAC',
          key,
          encoder.encode(`back-on-track/vault-chunks/gear/${block}`),
        );
        // Explicit byte order keeps boundaries identical on every device.
        const view = new DataView(digest);
        for (let word = 0; word < 8; word++)
          words[block * 8 + word] = view.getUint32(word * 4);
      }
      return words;
    })();
    gearTables.set(chunkKey, table);
  }
  return table;
}

/** Content-defined split: boundaries depend only on nearby bytes. */
export async function splitVaultContent(
  bytes: Uint8Array<ArrayBuffer>,
  chunkKey: string,
) {
  const gear = await gearTable(chunkKey);
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  let start = 0;
  let hash = 0;
  for (let index = 0; index < bytes.length; index++) {
    hash = ((hash << 1) + gear[bytes[index]!]!) >>> 0;
    const length = index + 1 - start;
    if (
      (length >= MIN_CHUNK && (hash & BOUNDARY_MASK) >>> 0 === 0) ||
      length >= MAX_CHUNK
    ) {
      pieces.push(bytes.subarray(start, index + 1));
      start = index + 1;
      hash = 0;
    }
  }
  if (start < bytes.length || !pieces.length)
    pieces.push(bytes.subarray(start));
  return pieces;
}

async function chunkId(chunkKey: string, bytes: Uint8Array<ArrayBuffer>) {
  return vaultEncode(
    new Uint8Array(
      await crypto.subtle.sign('HMAC', await hmacKey(chunkKey), bytes),
    ),
  );
}

/**
 * Encrypts `value` as a manifest plus chunks. Only chunks whose IDs are not in
 * `known` (already stored by the server) are encrypted and returned in `added`.
 */
export async function sealVaultChunks(
  key: CryptoKey,
  account: string,
  revision: number,
  value: unknown,
  chunkKey: string,
  known: ReadonlySet<string>,
  /** The JSON text of `value`, if the caller has it already. */
  text = JSON.stringify(value),
) {
  const pieces = await splitVaultContent(encoder.encode(text), chunkKey);
  const ids = await Promise.all(
    pieces.map((piece) => chunkId(chunkKey, piece)),
  );
  const added: VaultChunk[] = [];
  const queued = new Set<string>();
  for (const [index, id] of ids.entries()) {
    if (known.has(id) || queued.has(id)) continue;
    queued.add(id);
    added.push({
      id,
      payload: await encryptVaultChunk(key, account, id, pieces[index]!),
    });
  }
  const manifest = await encryptVault(
    key,
    account,
    revision,
    vaultManifestSchema.parse({ version: 1, chunkKey, chunks: ids }),
    'manifest',
  );
  return { manifest, ids, added };
}

/** Reads the chunk list from an authenticated manifest. */
export async function openVaultManifest(
  key: CryptoKey,
  account: string,
  revision: number,
  manifest: Ciphertext,
) {
  return vaultManifestSchema.parse(
    await decryptVault(key, account, revision, manifest, 'manifest'),
  );
}

/** Decrypts, authenticates and reassembles the chunks a manifest lists. */
export async function openVaultChunks(
  key: CryptoKey,
  account: string,
  chunkKey: string,
  ids: readonly string[],
  chunks: ReadonlyMap<string, Ciphertext>,
): Promise<unknown> {
  const plain = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const id of new Set(ids)) {
    const sealed = chunks.get(id);
    if (!sealed)
      throw new Error('Encrypted content is incomplete. No data was replaced.');
    const bytes = await decryptVaultChunk(key, account, id, sealed);
    if ((await chunkId(chunkKey, bytes)) !== id)
      throw new Error(
        'Encrypted content could not be authenticated. No data has been replaced.',
      );
    plain.set(id, bytes);
  }
  const total = ids.reduce((sum, id) => sum + plain.get(id)!.length, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const id of ids) {
    joined.set(plain.get(id)!, offset);
    offset += plain.get(id)!.length;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(joined));
  } catch {
    throw new Error(
      'Encrypted content could not be authenticated. No data has been replaced.',
    );
  }
}
