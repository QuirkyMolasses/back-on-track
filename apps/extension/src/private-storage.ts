import { z } from 'zod';
import {
  ciphertextSchema,
  extensionCacheKeySchema,
} from '../../../packages/domain/src/private-vault';
import {
  decryptVault,
  encryptVault,
  vaultDecode,
} from '../../../packages/domain/src/vault-crypto';

const LEASE = 'privateCacheLease';
const LEASE_MS = 90_000;
export const CACHE_LOCK_ALARM = 'private-cache-lock';
const privateKeys = [
  'pending',
  'pageCache',
  'pendingUploads',
  'desktopSeen',
  'fileCheckWork',
  'fileCheckUploads',
  'externalAccessNeeded',
  'localAIQueue',
  'localAICache',
  'localAISourceCache',
  'syncStatus',
  'fileCheckStatus',
  'backoffCause',
  'localAIStatus',
];
const protectedSlot = (slot: string) =>
  privateKeys.includes(slot) || slot.startsWith('privateSync:');
const envelope = z.object({
  format: z.literal('back-on-track/extension-cache'),
  account: z.string(),
  payload: ciphertextSchema,
});
const leaseSchema = z.object({
  account: z.string().uuid(),
  session: z.string().uuid(),
  cacheKey: extensionCacheKeySchema,
  expires: z.number(),
  tab: z.number().optional(),
});
type Lease = z.infer<typeof leaseSchema>;
const context = (account: string, slot: string) =>
  `extension-cache/${account}/${slot}`;
const storageKey = (account: string, slot: string) =>
  `privateCache:${account}:${slot}`;

function importKey(raw: string) {
  return crypto.subtle.importKey('raw', vaultDecode(raw), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
}

async function savedLease(): Promise<Lease | undefined> {
  const raw = await chrome.storage.session.get(LEASE);
  const parsed = leaseSchema.safeParse(raw[LEASE]);
  return parsed.success ? parsed.data : undefined;
}
async function lease() {
  const saved = await savedLease();
  return saved && saved.expires > Date.now() ? saved : undefined;
}

async function seal(
  account: string,
  slot: string,
  key: CryptoKey,
  value: unknown,
) {
  return {
    format: 'back-on-track/extension-cache',
    account,
    payload: await encryptVault(key, context(account, slot), 1, value),
  } satisfies z.infer<typeof envelope>;
}

export async function grantPrivateStorage(
  account: string,
  session: string,
  cacheKey: string,
  tab?: number,
) {
  const slot = 'privateSync:' + account;
  const values = await chrome.storage.local.get([...privateKeys, slot]);
  const legacy = Object.entries(values).filter(
    ([, value]) => value !== undefined,
  );
  const existing = await chrome.storage.local.get(
    legacy.map(([name]) => storageKey(account, name)),
  );
  const key = await importKey(cacheKey);
  const migrated: Record<string, unknown> = {};
  for (const [name, value] of legacy) {
    const target = storageKey(account, name);
    if (!existing[target])
      migrated[target] = await seal(account, name, key, value);
  }
  if (Object.keys(migrated).length) await chrome.storage.local.set(migrated);
  if (legacy.length)
    await chrome.storage.local.remove(legacy.map(([name]) => name));
  const expires = Date.now() + LEASE_MS;
  await chrome.storage.session.set({
    [LEASE]: { account, session, cacheKey, expires, tab },
  });
  await chrome.alarms?.create(CACHE_LOCK_ALARM, { when: expires });
}

export async function revokePrivateStorage(account: string, session: string) {
  const active = await savedLease();
  if (active?.account === account && active.session === session)
    await chrome.storage.session.remove(LEASE);
}

export async function revokePrivateTab(tab: number) {
  const active = await savedLease();
  if (active?.tab === tab) await chrome.storage.session.remove(LEASE);
}
export async function expirePrivateStorage() {
  const active = await savedLease();
  if (active && active.expires <= Date.now())
    await chrome.storage.session.remove(LEASE);
}

async function pairedPrivateAccount() {
  const { connectionAccount } =
    await chrome.storage.local.get('connectionAccount');
  if (typeof connectionAccount !== 'string') return undefined;
  const pin = 'privateModePin:' + connectionAccount;
  return (await chrome.storage.local.get(pin))[pin]
    ? connectionAccount
    : undefined;
}

export const importerStorage = {
  isPrivate: async () => Boolean(await pairedPrivateAccount()),
  async get(keys: string | string[]) {
    const list = typeof keys === 'string' ? [keys] : keys;
    const slots = list.filter(protectedSlot);
    if (!slots.length) return chrome.storage.local.get(keys);
    const account = await pairedPrivateAccount();
    if (!account) return chrome.storage.local.get(keys);
    const values = await chrome.storage.local.get(
      list.filter((slot) => !protectedSlot(slot)),
    );
    const active = await lease();
    if (!active || active.account !== account) return values;
    const stored = await chrome.storage.local.get(
      slots.map((slot) => storageKey(account, slot)),
    );
    const key = await importKey(active.cacheKey);
    for (const slot of slots) {
      const value = stored[storageKey(account, slot)];
      if (value === undefined) continue;
      const parsed = envelope.parse(value);
      if (parsed.account !== account)
        throw new Error('Encrypted importer data is for another account.');
      values[slot] = await decryptVault(
        key,
        context(account, slot),
        1,
        parsed.payload,
      );
    }
    if (
      (await lease())?.session !== active.session ||
      (await pairedPrivateAccount()) !== account
    )
      throw new Error('The importer account was locked or changed.');
    return values;
  },
  async set(values: Record<string, unknown>) {
    const slots = Object.keys(values).filter(protectedSlot);
    if (!slots.length) return chrome.storage.local.set(values);
    const account = await pairedPrivateAccount();
    if (!account) return chrome.storage.local.set(values);
    const active = await lease();
    if (!active || active.account !== account)
      throw new Error(
        'Unlock Back on Track to update encrypted importer data.',
      );
    const key = await importKey(active.cacheKey);
    const sealed = { ...values };
    for (const slot of slots) {
      sealed[storageKey(account, slot)] = await seal(
        account,
        slot,
        key,
        values[slot],
      );
      delete sealed[slot];
    }
    if (
      (await lease())?.session !== active.session ||
      (await pairedPrivateAccount()) !== account
    )
      throw new Error('The importer account was locked or changed.');
    await chrome.storage.local.set(sealed);
  },
  async remove(keys: string | string[]) {
    const list = typeof keys === 'string' ? [keys] : keys;
    const account = await pairedPrivateAccount();
    await chrome.storage.local.remove(
      account
        ? [
            ...list,
            ...list
              .filter(protectedSlot)
              .map((slot) => storageKey(account, slot)),
          ]
        : list,
    );
  },
};
