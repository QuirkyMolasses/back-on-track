// A secret that lets Privatemode find again what it has read for this account
// (https://docs.privatemode.ai/api/prompt-caching/). Random, kept in the
// encrypted vault like a key, and sent only inside the encrypted request.
import { z } from 'zod';
import type { PrivateVaultController } from './private-vault-controller';

const PATH = '/api/assistant/cache-salt';
export const cacheSaltSchema = z.strictObject({
  id: z.literal('privatemode'),
  salt: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.iso.datetime(),
});
const known = new WeakMap<PrivateVaultController, Promise<string>>();
async function read(vault: PrivateVaultController) {
  const { salts } = z
    .object({ salts: z.array(cacheSaltSchema) })
    .parse(await vault.api(PATH, 'GET'));
  if (salts[0]) return salts[0].salt;
  const salt = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  const createdAt = new Date().toISOString();
  await vault.api(PATH, 'PUT', [{ id: 'privatemode', salt, createdAt }]);
  return salt;
}
/** Undefined when it cannot be read: then nothing is reused. */
export function cacheSalt(vault: PrivateVaultController) {
  const found = known.get(vault) ?? read(vault);
  known.set(vault, found);
  return found.catch(() => {
    known.delete(vault);
    return undefined;
  });
}
