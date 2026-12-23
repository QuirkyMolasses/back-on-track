import {
  ciphertextSchema,
  vaultHeaderSchema,
  type Ciphertext,
  type VaultHeader,
} from './private-vault';
const encoder = new TextEncoder();
/** Distinct AAD purposes so one ciphertext can never stand in for another. */
export type VaultPurpose = 'content' | 'journal' | 'manifest';
export const VAULT_ITERATIONS = 600_000;
/** Browsers of 2025 and later convert base64 themselves, far faster. */
type NativeBase64 = {
  toBase64?: (options: object) => string;
};
const nativeDecode = (
  Uint8Array as unknown as {
    fromBase64?: (text: string) => Uint8Array<ArrayBuffer>;
  }
).fromBase64?.bind(Uint8Array);
export function vaultEncode(bytes: Uint8Array): string {
  const native = bytes as NativeBase64;
  if (native.toBase64)
    return native.toBase64({ alphabet: 'base64url', omitPadding: true });
  // In blocks: one call per byte made saving large vaults slow.
  let text = '';
  for (let start = 0; start < bytes.length; start += 0x8000)
    text += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(text)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}
export function vaultDecode(text: string): Uint8Array<ArrayBuffer> {
  const standard = text.replaceAll('-', '+').replaceAll('_', '/');
  if (nativeDecode) return nativeDecode(standard);
  const raw = atob(standard);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++)
    bytes[index] = raw.charCodeAt(index);
  return bytes;
}
function context(account: string, kind: string) {
  return encoder.encode(`back-on-track/private-vault/v1/${account}/${kind}`);
}
async function passwordKey(password: string, salt: Uint8Array<ArrayBuffer>) {
  if (!password || encoder.encode(password).length > 4096)
    throw new Error('Invalid encryption password');
  const material = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password.normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: VAULT_ITERATIONS },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}
async function encryptBytes(
  key: CryptoKey,
  bytes: Uint8Array<ArrayBuffer>,
  additionalData: Uint8Array<ArrayBuffer>,
): Promise<Ciphertext> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData, tagLength: 128 },
    key,
    bytes,
  );
  return {
    version: 1,
    iv: vaultEncode(iv),
    data: vaultEncode(new Uint8Array(data)),
  };
}
async function decryptBytes(
  key: CryptoKey,
  value: Ciphertext,
  additionalData: Uint8Array<ArrayBuffer>,
) {
  const checked = ciphertextSchema.parse(value);
  return new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: vaultDecode(checked.iv),
        additionalData,
        tagLength: 128,
      },
      key,
      vaultDecode(checked.data),
    ),
  );
}
export async function createVaultKey(account: string, password: string) {
  if (password.normalize('NFC').length < 12)
    throw new Error('Use an encryption password of at least 12 characters.');
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const raw = crypto.getRandomValues(new Uint8Array(32));
  try {
    const wrappingKey = await passwordKey(password, salt);
    const wrappedKey = await encryptBytes(
      wrappingKey,
      raw,
      context(account, 'key'),
    );
    const key = await crypto.subtle.importKey(
      'raw',
      raw,
      { name: 'AES-GCM' },
      false,
      ['encrypt', 'decrypt'],
    );
    const header: VaultHeader = {
      version: 1,
      salt: vaultEncode(salt),
      iterations: VAULT_ITERATIONS,
      wrappedKey,
    };
    return { key, header };
  } finally {
    raw.fill(0);
  }
}
export async function unlockVaultKey(
  account: string,
  password: string,
  source: VaultHeader,
) {
  const header = vaultHeaderSchema.parse(source);
  try {
    const wrappingKey = await passwordKey(password, vaultDecode(header.salt));
    const raw = await decryptBytes(
      wrappingKey,
      header.wrappedKey,
      context(account, 'key'),
    );
    try {
      return await crypto.subtle.importKey(
        'raw',
        raw,
        { name: 'AES-GCM' },
        false,
        ['encrypt', 'decrypt'],
      );
    } finally {
      raw.fill(0);
    }
  } catch {
    throw new Error(
      'The encryption password is incorrect, or the encrypted key has been damaged.',
    );
  }
}
export async function linkVaultKey(
  scope: string,
  accountKey: CryptoKey,
  previous?: { password: string; header: VaultHeader },
) {
  const raw = previous
    ? await readLegacyKey(previous)
    : crypto.getRandomValues(new Uint8Array(32));
  try {
    const wrappedKey = await encryptBytes(
      accountKey,
      raw,
      context(scope, 'account-link'),
    );
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ]);
    return { key, wrappedKey };
  } finally {
    raw.fill(0);
  }

  async function readLegacyKey({
    password,
    header: source,
  }: NonNullable<typeof previous>) {
    const header = vaultHeaderSchema.parse(source);
    try {
      return await decryptBytes(
        await passwordKey(password, vaultDecode(header.salt)),
        header.wrappedKey,
        context(scope, 'key'),
      );
    } catch {
      throw new Error('The previous assistant password is incorrect.');
    }
  }
}

export async function openLinkedVaultKey(
  scope: string,
  accountKey: CryptoKey,
  wrappedKey: Ciphertext,
) {
  const raw = await decryptBytes(
    accountKey,
    wrappedKey,
    context(scope, 'account-link'),
  );
  try {
    return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ]);
  } finally {
    raw.fill(0);
  }
}

export async function encryptVault(
  key: CryptoKey,
  account: string,
  revision: number,
  value: unknown,
  purpose: VaultPurpose = 'content',
) {
  return encryptBytes(
    key,
    encoder.encode(JSON.stringify(value)),
    context(account, `${purpose}/${revision}`),
  );
}
/** Encrypts one content chunk; its AAD binds the account and the chunk ID. */
export function encryptVaultChunk(
  key: CryptoKey,
  account: string,
  id: string,
  bytes: Uint8Array<ArrayBuffer>,
) {
  return encryptBytes(key, bytes, context(account, `chunk/${id}`));
}
export async function decryptVaultChunk(
  key: CryptoKey,
  account: string,
  id: string,
  value: Ciphertext,
) {
  try {
    return await decryptBytes(key, value, context(account, `chunk/${id}`));
  } catch {
    throw new Error(
      'Encrypted content could not be authenticated. No data has been replaced.',
    );
  }
}
export async function decryptVault(
  key: CryptoKey,
  account: string,
  revision: number,
  value: Ciphertext,
  purpose: VaultPurpose = 'content',
): Promise<unknown> {
  try {
    const raw = await decryptBytes(
      key,
      value,
      context(account, `${purpose}/${revision}`),
    );
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    throw new Error(
      'Encrypted content could not be authenticated. No data has been replaced.',
    );
  }
}

/** A write-only upload key: the extension never receives the account's content key. */
export async function createVaultInboxKeys() {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSA-OAEP',
      modulusLength: 3072,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['encrypt', 'decrypt'],
  );
  return {
    publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey),
    privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey),
  };
}
export async function sealVaultInbox(
  account: string,
  id: string,
  publicKey: JsonWebKey,
  value: unknown,
) {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  try {
    const recipient = await crypto.subtle.importKey(
      'jwk',
      publicKey,
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      false,
      ['encrypt'],
    );
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ]);
    const wrapped = await crypto.subtle.encrypt(
      { name: 'RSA-OAEP', label: context(account, `inbox-key/${id}`) },
      recipient,
      raw,
    );
    return {
      id,
      key: vaultEncode(new Uint8Array(wrapped)),
      payload: await encryptBytes(
        key,
        encoder.encode(JSON.stringify(value)),
        context(account, `inbox/${id}`),
      ),
    };
  } finally {
    raw.fill(0);
  }
}
export async function openVaultInbox(
  account: string,
  value: import('./private-vault').PrivateInbox,
  privateKey: JsonWebKey,
): Promise<unknown> {
  const recipient = await crypto.subtle.importKey(
    'jwk',
    privateKey,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['decrypt'],
  );
  const raw = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'RSA-OAEP', label: context(account, `inbox-key/${value.id}`) },
      recipient,
      vaultDecode(value.key),
    ),
  );
  try {
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
      'decrypt',
    ]);
    const bytes = await decryptBytes(
      key,
      value.payload,
      context(account, `inbox/${value.id}`),
    );
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } finally {
    raw.fill(0);
  }
}

export async function changeVaultPassword(
  account: string,
  oldPassword: string,
  newPassword: string,
  source: VaultHeader,
): Promise<VaultHeader> {
  if (newPassword.normalize('NFC').length < 12)
    throw new Error('Use an encryption password of at least 12 characters.');
  const header = vaultHeaderSchema.parse(source);
  const oldKey = await passwordKey(oldPassword, vaultDecode(header.salt));
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = await decryptBytes(
      oldKey,
      header.wrappedKey,
      context(account, 'key'),
    );
  } catch {
    throw new Error('The current encryption password is incorrect.');
  }
  try {
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const newKey = await passwordKey(newPassword, salt);
    return {
      ...header,
      salt: vaultEncode(salt),
      wrappedKey: await encryptBytes(newKey, raw, context(account, 'key')),
    };
  } finally {
    raw.fill(0);
  }
}
