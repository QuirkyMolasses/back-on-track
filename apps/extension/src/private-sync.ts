import { z } from 'zod';
import {
  privateExtensionGrantSchema,
  privateDatabaseSchema,
  privateInboxSchema,
  inboxPublicKeySchema,
  privateExtensionTables,
  type PrivateDatabase,
} from '../../../packages/domain/src/private-vault';
import { sealVaultInbox } from '../../../packages/domain/src/vault-crypto';
import { PrivateContentDatabase } from '../../web/src/private-content-db';
import { privateContentApi } from '../../web/src/private-content-api';
import { grantPrivateStorage, importerStorage } from './private-storage';
declare const __APP_ORIGIN__: string;
const modeSchema = z.object({
  accountId: z.string().uuid(),
  active: z.boolean(),
  requiresEncryption: z.boolean().default(false),
  publicKey: inboxPublicKeySchema.nullable(),
});
type Transport = (
  path: string,
  method?: string,
  body?: unknown,
) => Promise<unknown>;
let queue: Promise<unknown> = Promise.resolve();
export async function acceptPrivateConfiguration(value: unknown, tab?: number) {
  const result = queue.then(
    () => storePrivateConfiguration(value, tab),
    () => storePrivateConfiguration(value, tab),
  );
  queue = result.catch(() => {});
  return result;
}
async function storePrivateConfiguration(value: unknown, tab?: number) {
  const data = privateExtensionGrantSchema.parse(value);
  if (
    Object.keys(data.database.tables).some(
      (t) => !(privateExtensionTables as readonly string[]).includes(t),
    )
  )
    throw new Error('Only importer metadata may be shared with the extension.');
  const stored = await chrome.storage.local.get([
    'connectionToken',
    'connectionAccount',
  ]);
  if (!stored.connectionToken || stored.connectionAccount !== data.accountId)
    throw new Error('Pair this extension with the same account first.');
  const r = await fetch(__APP_ORIGIN__ + '/api/private-mode', {
    headers: { Authorization: 'Bearer ' + String(stored.connectionToken) },
    redirect: 'error',
    cache: 'no-store',
  });
  if (!r.ok) throw new Error('Connection no longer authorized.');
  const mode = modeSchema.parse(await r.json());
  if (
    !mode.active ||
    mode.accountId !== data.accountId ||
    mode.publicKey?.n !== data.publicKey.n
  )
    throw new Error('Encrypted upload identity could not be verified.');
  // Keep local queued imports and receipts; the website's latest verified importer view wins otherwise.
  const key = 'privateSync:' + data.accountId;
  await chrome.storage.local.set({
    privateSyncActive: true,
    ['privateModePin:' + data.accountId]: true,
  });
  await grantPrivateStorage(data.accountId, data.session, data.cacheKey, tab);
  const current = await importerStorage.get(key);
  const previous = current[key] as { database?: PrivateDatabase } | undefined;
  const database = privateDatabaseSchema.parse(data.database);
  for (const t of [
    '_private_commands',
    '_extension_receipts',
    '_extension_inbox',
  ])
    if (previous?.database?.tables[t])
      database.tables[t] = previous.database.tables[t];
  await importerStorage.set({
    [key]: { accountId: data.accountId, publicKey: data.publicKey, database },
  });
}
export async function encryptedExtensionApi(
  path: string,
  method: string,
  body: unknown,
  transport: Transport,
): Promise<{ handled: boolean; value?: unknown }> {
  const mode = modeSchema.parse(await transport('/api/private-mode', 'GET'));
  const identity = await chrome.storage.local.get([
    'connectionAccount',
    'privateSync:' + mode.accountId,
    'privateModePin:' + mode.accountId,
  ]);
  if (
    identity.connectionAccount &&
    identity.connectionAccount !== mode.accountId
  )
    throw new Error(
      'Die Verbindung gehört zu einem anderen Konto. Erweiterung neu verbinden.',
    );
  if (!mode.active) {
    if (mode.requiresEncryption)
      throw new Error(
        'Open Back on Track and unlock the account before syncing.',
      );
    if (
      identity['privateSync:' + mode.accountId] ||
      identity['privateModePin:' + mode.accountId]
    )
      throw new Error('Encrypted sync cannot downgrade to readable uploads.');
    return { handled: false };
  }

  await chrome.storage.local.set({
    ['privateModePin:' + mode.accountId]: true,
  });

  const key = 'privateSync:' + mode.accountId;
  const run = async () => {
    const stored = await importerStorage.get(key);
    const local = z
      .object({
        accountId: z.string(),
        publicKey: inboxPublicKeySchema,
        database: privateDatabaseSchema,
      })
      .safeParse(stored[key]);
    if (!local.success)
      throw new Error(
        'Öffne Back on Track und entsperre deine Daten, damit diese Erweiterung die verschlüsselte Synchronisation einrichten kann. Es wurden keine lesbaren Daten hochgeladen.',
      );
    if (local.data.publicKey.n !== mode.publicKey?.n)
      throw new Error(
        'Der Upload-Schlüssel hat sich geändert. Entsperrte Website erneut öffnen.',
      );
    const database = new PrivateContentDatabase(
      mode.accountId,
      local.data.database,
    );
    if (path === '/api/integration' && method === 'GET') {
      const status = await privateContentApi(database, path, method);
      return {
        handled: true,
        value: {
          ...(status as Record<string, unknown>),
          accountId: mode.accountId,
        },
      };
    }
    const allowed = [
      '/api/integration/discovery',
      '/api/integration/sync',
      '/api/integration/file-checks',
      '/api/integration/report',
      '/api/integration/local-classification',
    ];
    if (!allowed.includes(path))
      throw new Error(
        'This connection can only synchronize encrypted importer metadata.',
      );
    const pending = database.rows('_extension_inbox');
    if (method !== 'GET') {
      let entry = pending.find(
        (r) =>
          r.path === path && JSON.stringify(r.body) === JSON.stringify(body),
      );
      if (!entry) {
        const id = crypto.randomUUID();
        const envelope = await sealVaultInbox(
          mode.accountId,
          id,
          local.data.publicKey,
          { path, method, body },
        );
        entry = { id, path, method, body, envelope };
        pending.push(entry);
      }
      await importerStorage.set({
        [key]: { ...local.data, database: database.state },
      });
      // Each queued envelope is reused exactly after failures, including lost responses.
      for (const upload of [...pending]) {
        await transport(
          '/api/private-inbox',
          'POST',
          privateInboxSchema.parse(upload.envelope),
        );
        const previous = database
          .rows('_extension_receipts')
          .find((r) => r.id === upload.id);
        if (!previous) {
          const response = await privateContentApi(
            database,
            String(upload.path),
            String(upload.method),
            upload.body,
          );
          database.put('_extension_receipts', { id: upload.id, response });
        }
        database.remove('_extension_inbox', (r) => r.id === upload.id);
        await importerStorage.set({
          [key]: { ...local.data, database: database.state },
        });
      }
      const response = database
        .rows('_extension_receipts')
        .find((r) => r.id === entry.id)?.response;
      return { handled: true, value: response };
    }
    return {
      handled: true,
      value: await privateContentApi(database, path, method, body),
    };
  };
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}
