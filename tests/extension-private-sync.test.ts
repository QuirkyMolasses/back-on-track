import { afterEach, expect, it, vi } from 'vitest';
import {
  acceptPrivateConfiguration,
  encryptedExtensionApi,
} from '../apps/extension/src/private-sync';
import {
  createVaultInboxKeys,
  openVaultInbox,
  vaultEncode,
} from '../packages/domain/src/vault-crypto';
import { privateInboxSchema } from '../packages/domain/src/private-vault';
import {
  importerStorage,
  revokePrivateStorage,
} from '../apps/extension/src/private-storage';
const account = '00000000-0000-4000-8000-000000000001';
afterEach(() => vi.unstubAllGlobals());
async function setup() {
  const keys = await createVaultInboxKeys();
  const state: Record<string, unknown> = {
    connectionToken: 'synthetic-connection',
    connectionAccount: account,
  };
  const session: Record<string, unknown> = {};
  const storage = (store: Record<string, unknown>) => ({
    get: async (input: string | string[]) =>
      Object.fromEntries(
        (typeof input === 'string' ? [input] : input)
          .filter((k) => k in store)
          .map((k) => [k, structuredClone(store[k])]),
      ),
    set: async (value: Record<string, unknown>) => {
      Object.assign(store, structuredClone(value));
    },
    remove: async (input: string | string[]) => {
      for (const key of typeof input === 'string' ? [input] : input)
        delete store[key];
    },
  });
  vi.stubGlobal('__APP_ORIGIN__', 'https://app.example');
  vi.stubGlobal('chrome', {
    storage: {
      local: storage(state),
      session: storage(session),
    },
  });
  let active = true;
  const mode = () => ({
    accountId: account,
    active,
    publicKey: active ? keys.publicKey : null,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(async () => Response.json(mode())),
  );
  const grant = {
    kind: 'back-on-track/private-config',
    version: 1,
    nonce: crypto.randomUUID(),
    session: crypto.randomUUID(),
    cacheKey: vaultEncode(crypto.getRandomValues(new Uint8Array(32))),
    accountId: account,
    publicKey: keys.publicKey,
    database: { version: 1, tables: {} },
  };
  await acceptPrivateConfiguration(grant);
  return {
    keys,
    state,
    grant,
    session,
    mode,
    downgrade: () => {
      active = false;
    },
  };
}
it('uploads only sealed importer operations and reuses the exact envelope after a lost response', async () => {
  const { keys, mode } = await setup();
  const received: unknown[] = [];
  let fail = true;
  const transport = vi
    .fn()
    .mockImplementation(
      async (path: string, _method?: string, body?: unknown) => {
        if (path === '/api/private-mode') return mode();
        expect(path).toBe('/api/private-inbox');
        received.push(body);
        if (fail) {
          fail = false;
          throw new TypeError('lost synthetic response');
        }
        return { queued: true };
      },
    );
  const body = { error: 'Private diagnostic sentinel' };
  await expect(
    encryptedExtensionApi('/api/integration/report', 'POST', body, transport),
  ).rejects.toThrow('lost');
  const saved = await encryptedExtensionApi(
    '/api/integration/report',
    'POST',
    body,
    transport,
  );
  expect(saved).toEqual({ handled: true, value: { ok: true } });
  expect(received).toHaveLength(2);
  expect(received[0]).toEqual(received[1]);
  expect(JSON.stringify(received)).not.toContain('Private diagnostic');
  expect(
    await openVaultInbox(
      account,
      privateInboxSchema.parse(received[1]),
      keys.privateKey,
    ),
  ).toEqual({ path: '/api/integration/report', method: 'POST', body });
});
it('migrates importer caches and needs an active browser unlock grant to read them', async () => {
  const { grant, state, session } = await setup();
  const item = {
    title: 'Private pending import',
    url: 'https://test.example/course',
  };
  state.pendingUploads = [item];
  await acceptPrivateConfiguration(grant);
  expect(state).not.toHaveProperty('pendingUploads');
  expect(JSON.stringify(state)).not.toContain(item.title);
  expect(JSON.stringify(state)).not.toContain(grant.cacheKey);
  expect(await importerStorage.get('pendingUploads')).toEqual({
    pendingUploads: [item],
  });
  await revokePrivateStorage(account, grant.session);
  expect(Object.keys(session)).toHaveLength(0);
  expect(await importerStorage.get('pendingUploads')).toEqual({});
  await expect(importerStorage.set({ pendingUploads: [item] })).rejects.toThrow(
    'Unlock',
  );
  await acceptPrivateConfiguration(grant);
  expect(await importerStorage.get('pendingUploads')).toEqual({
    pendingUploads: [item],
  });
});
it('refuses ungranted content, the wrong paired account and readable downgrade', async () => {
  const { grant, state, downgrade, mode } = await setup();
  await expect(
    acceptPrivateConfiguration({
      ...grant,
      database: {
        version: 1,
        tables: { courses: [{ name: 'Private course' }] },
      },
    }),
  ).rejects.toThrow('Only importer metadata');
  state.connectionAccount = '00000000-0000-4000-8000-000000000002';
  await expect(acceptPrivateConfiguration(grant)).rejects.toThrow(
    'same account',
  );
  state.connectionAccount = account;
  downgrade();
  const transport = vi.fn().mockImplementation(async () => mode());
  await expect(
    encryptedExtensionApi(
      '/api/integration/report',
      'POST',
      { error: 'secret' },
      transport,
    ),
  ).rejects.toThrow('downgrade');
  expect(transport).toHaveBeenCalledTimes(1);
});
it('keeps legacy unencrypted accounts working until they explicitly activate encryption', async () => {
  const { state, downgrade, mode } = await setup();
  delete state['privateSync:' + account];
  delete state['privateModePin:' + account];
  downgrade();
  expect(
    await encryptedExtensionApi(
      '/api/integration',
      'GET',
      undefined,
      async () => mode(),
    ),
  ).toEqual({ handled: false });
});

it('pins an observed encrypted account even before importer configuration is available', async () => {
  const { state, downgrade, mode } = await setup();
  delete state[`privateCache:${account}:privateSync:${account}`];
  delete state['privateModePin:' + account];
  await expect(
    encryptedExtensionApi('/api/integration', 'GET', undefined, async () =>
      mode(),
    ),
  ).rejects.toThrow('entsperre');
  expect(state['privateModePin:' + account]).toBe(true);
  downgrade();
  await expect(
    encryptedExtensionApi(
      '/api/integration/report',
      'POST',
      { error: 'secret' },
      async () => mode(),
    ),
  ).rejects.toThrow('downgrade');
});

it('applies importer discovery and document batches locally while uploading only opaque envelopes', async () => {
  const { mode, keys } = await setup(),
    uploads: unknown[] = [];
  const transport = async (path: string, _method?: string, body?: unknown) => {
    if (path === '/api/private-mode') return mode();
    expect(path).toBe('/api/private-inbox');
    uploads.push(body);
    return { queued: true };
  };
  const course = {
    id: 'kit:crs:100',
    title: 'Private analysis',
    url: 'https://ilias.studium.kit.edu/goto.php/crs/100',
  };
  await encryptedExtensionApi(
    '/api/integration/discovery',
    'POST',
    {
      accountId: account,
      scope: 'favorites',
      coverage: 'visible-only',
      complete: true,
      sourceFound: true,
      courses: [course],
    },
    transport,
  );
  const at = new Date().toISOString();
  const batch = {
    version: 2,
    requestId: crypto.randomUUID(),
    accountId: account,
    sourceKey: 'browser',
    checkedAt: at,
    courses: [
      {
        ...course,
        complete: true,
        warnings: [],
        documents: [
          {
            id: 'kit:file:1',
            title: 'Private Vorlesung 1.pdf',
            url: 'https://ilias.studium.kit.edu/goto.php/file/1',
            objectType: 'file',
            objectId: null,
            documentId: null,
            folderPath: ['Vorlesungen'],
            format: 'pdf',
            description: '',
            uploadedOn: '2026-11-20',
            modifiedOn: null,
            detectedAt: at,
          },
        ],
      },
    ],
  };
  const result = await encryptedExtensionApi(
    '/api/integration/sync',
    'POST',
    batch,
    transport,
  );
  expect(result).toMatchObject({
    handled: true,
    value: { documents: 1, added: 1, acceptedCourseIds: ['kit:crs:100'] },
  });
  const status = await encryptedExtensionApi(
    '/api/integration',
    'GET',
    undefined,
    transport,
  );
  expect(status).toMatchObject({
    value: {
      courses: [
        expect.objectContaining({
          source_id: 'kit:crs:100',
          title: 'Private analysis',
        }),
      ],
    },
  });
  expect(uploads).toHaveLength(2);
  expect(JSON.stringify(uploads)).not.toContain('Private');
  expect(
    await openVaultInbox(
      account,
      privateInboxSchema.parse(uploads[1]),
      keys.privateKey,
    ),
  ).toEqual({ path: '/api/integration/sync', method: 'POST', body: batch });
});
