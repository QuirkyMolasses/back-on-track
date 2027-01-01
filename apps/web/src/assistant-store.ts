import { isExternal } from '../../../packages/domain/src/chat-models';
import {
  assistantOutboundSchema,
  type AssistantOutbound,
} from '../../../packages/domain/src/assistant';
import {
  agentSettingsSchema,
  AGENT_OLD_DEFAULT_MAX_TOKENS,
  DEFAULT_AGENT_SETTINGS,
  isOldAgentPrompt,
  type AgentSettings,
} from '../../../packages/domain/src/agent';
import {
  ciphertextSchema,
  type Ciphertext,
  type VaultHeader,
} from '../../../packages/domain/src/private-vault';
import {
  createVaultKey,
  decryptVault,
  encryptVault,
  unlockVaultKey,
  vaultEncode,
  linkVaultKey,
  openLinkedVaultKey,
} from '../../../packages/domain/src/vault-crypto';
export type CourseDocument = { id: string; name: string; addedAt: number };
type CourseDocumentRecord = {
  id: string;
  account: string;
  course: string;
  metadata: Ciphertext;
  text: Ciphertext;
  /** The file itself, to attach it; documents added before have none. */
  file?: Ciphertext;
};
/** Larger files are only read, not kept. */
const KEPT_FILE = 5 * 1024 * 1024;

let opened: Promise<IDBDatabase> | undefined;
function database() {
  return (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('back-on-track-assistant', 4);
    let blocked = false;
    request.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion < 1) {
        request.result.createObjectStore('keys');
        request.result.createObjectStore('requests');
      }
      if (oldVersion < 2) request.result.createObjectStore('preferences');
      if (oldVersion < 3)
        request.result
          .createObjectStore('course-documents')
          .createIndex('course', ['account', 'course']);
      if (oldVersion < 4) {
        const memory = request.result.createObjectStore('agent-memory');
        memory.createIndex('scope', ['account', 'scope']);
        memory.createIndex('entry', ['account', 'scope', 'id']);
      }
    };
    request.onblocked = () => {
      blocked = true;
      reject(
        new Error(
          'Close other Back on Track tabs before retrying the assistant storage upgrade.',
        ),
      );
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => {
        db.close();
        opened = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error: unknown) => {
    opened = undefined;
    throw error;
  }));
}
export { database as assistantDatabase };

async function readRecord(
  store: 'keys' | 'preferences',
  name: string,
): Promise<unknown> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).get(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

type AssistantHeader = VaultHeader | { version: 2; wrappedKey: Ciphertext };

export async function readAssistantHeader(account: string) {
  return (await readRecord('keys', account)) as AssistantHeader | undefined;
}

async function writeRecord(
  store: 'keys' | 'requests' | 'preferences' | 'course-documents',
  write: (store: IDBObjectStore) => void,
) {
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(store, 'readwrite', {
      durability: 'strict',
    });
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Encrypted local save failed.'));
    write(transaction.objectStore(store));
  });
}

export async function unlockAssistant(account: string, password: string) {
  const scope = `assistant/${account}`;
  const existing = await readAssistantHeader(account);
  if (existing?.version === 2)
    throw new Error('Unlock your account to open the assistant.');
  if (existing) return unlockVaultKey(scope, password, existing);
  const { key, header } = await createVaultKey(scope, password);
  try {
    await writeRecord('keys', (store) => store.add(header, account));
    return key;
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'ConstraintError')
      throw error;
    const saved = await readAssistantHeader(account);
    if (saved?.version !== 1) throw error;
    return unlockVaultKey(scope, password, saved);
  }
}

export async function openAccountAssistant(
  account: string,
  accountKey: CryptoKey,
  previousPassword: string,
) {
  const scope = `assistant/${account}`;
  const existing = await readAssistantHeader(account);
  if (existing?.version === 2)
    return openLinkedVaultKey(scope, accountKey, existing.wrappedKey);
  const { key, wrappedKey } = await linkVaultKey(
    scope,
    accountKey,
    existing && { password: previousPassword, header: existing },
  );
  const db = await database();
  const committed = await new Promise<boolean>((resolve, reject) => {
    const transaction = db.transaction('keys', 'readwrite', {
      durability: 'strict',
    });
    const store = transaction.objectStore('keys');
    let replaced = false;
    const current = store.get(account);
    current.onsuccess = () => {
      const header = current.result as AssistantHeader | undefined;
      if (header?.wrappedKey.data !== existing?.wrappedKey.data) return;
      store.put({ version: 2, wrappedKey } satisfies AssistantHeader, account);
      replaced = true;
    };
    transaction.oncomplete = () => resolve(replaced);
    transaction.onabort = () => reject(transaction.error);
  });
  if (committed) return key;
  const saved = await readAssistantHeader(account);
  if (saved?.version === 2)
    return openLinkedVaultKey(scope, accountKey, saved.wrappedKey);
  throw new Error('The assistant key changed. Unlock the account again.');
}

export async function saveAssistantPreprompt(
  account: string,
  key: CryptoKey,
  text: string,
) {
  const prompt = text.trim();
  const payload = prompt
    ? await encryptVault(key, `assistant/${account}/preprompt`, 1, prompt)
    : undefined;
  await writeRecord('preferences', (store) => {
    if (payload) store.put(payload, account);
    else store.delete(account);
  });
}

export async function readPrepromptForSend(account: string, key: CryptoKey) {
  const payload = await readRecord('preferences', account);
  if (payload === undefined) return '';
  const prompt = await decryptVault(
    key,
    `assistant/${account}/preprompt`,
    1,
    ciphertextSchema.parse(payload),
  );
  if (typeof prompt !== 'string')
    throw new Error('Invalid encrypted preprompt.');
  return prompt;
}

const settingsKey = (account: string) => `${account}/agent-settings`;
const lastAgentKey = (account: string) => `${account}/last-agent-request`;

/** The user's agent settings (encrypted on this device), or the defaults. */
export async function readAgentSettings(
  account: string,
  key: CryptoKey,
): Promise<AgentSettings> {
  const payload = await readRecord('preferences', settingsKey(account));
  if (payload === undefined) return DEFAULT_AGENT_SETTINGS;
  const value = await decryptVault(
    key,
    `assistant/${account}/agent-settings`,
    1,
    ciphertextSchema.parse(payload),
  );
  // Settings saved by an older version fall back to defaults field by field.
  const parsed = agentSettingsSchema.partial().safeParse(value);
  const merged = {
    ...DEFAULT_AGENT_SETTINGS,
    ...(parsed.success ? parsed.data : {}),
  };
  // The old default answer length is too short for written documents.
  if (merged.maxTokens === AGENT_OLD_DEFAULT_MAX_TOKENS)
    merged.maxTokens = DEFAULT_AGENT_SETTINGS.maxTokens;
  if (isOldAgentPrompt(merged.systemPrompt))
    merged.systemPrompt = DEFAULT_AGENT_SETTINGS.systemPrompt;
  // This one answers in every chat: see isExternal.
  if (merged.model && isExternal(merged.model)) merged.model = null;
  return agentSettingsSchema.catch(DEFAULT_AGENT_SETTINGS).parse(merged);
}

export async function saveAgentSettings(
  account: string,
  key: CryptoKey,
  settings: AgentSettings | null,
) {
  const value = settings && agentSettingsSchema.parse(settings);
  const payload = value
    ? await encryptVault(key, `assistant/${account}/agent-settings`, 1, value)
    : undefined;
  await writeRecord('preferences', (store) => {
    if (payload) store.put(payload, settingsKey(account));
    else store.delete(settingsKey(account));
  });
}

/** The last agent request recorded on this device, decrypted. */
export async function readLastAgentRequest(account: string, key: CryptoKey) {
  const id = await readRecord('preferences', lastAgentKey(account));
  if (typeof id !== 'string') return null;
  const db = await database();
  const payload = await new Promise<unknown>((resolve, reject) => {
    const request = db
      .transaction('requests')
      .objectStore('requests')
      .get([account, id]);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  if (payload === undefined) return null;
  const value = (await decryptVault(
    key,
    `assistant/${account}/${id}`,
    1,
    ciphertextSchema.parse(payload),
  )) as { createdAt: string; request: unknown };
  return {
    createdAt: value.createdAt,
    request: assistantOutboundSchema.parse(value.request),
  };
}

/**
 * Requests recorded since the page was opened. Long work sends hundreds of
 * them, each with everything it carries, so only the newest are kept.
 */
const recorded: [string, string][] = [];
const KEPT_REQUESTS = 20;

export async function recordAssistantRequest(
  account: string,
  key: CryptoKey,
  request: AssistantOutbound,
) {
  const id = crypto.randomUUID();
  const scope = `assistant/${account}/${id}`;
  const sent = assistantOutboundSchema.parse(request);
  const payload = await encryptVault(key, scope, 1, {
    createdAt: new Date().toISOString(),
    request: sent,
  });
  // The local record and the check that the encrypted copy opens back to the
  // same request are independent, so they run together. Only the decrypted
  // copy is sent, and only after the record is safely written.
  const [, value] = await Promise.all([
    writeRecord('requests', (store) => store.add(payload, [account, id])).then(
      async () => {
        // Remember which request was the latest, for the settings view.
        if (sent.kind === 'agent')
          await writeRecord('preferences', (store) =>
            store.put(id, lastAgentKey(account)),
          );
        recorded.push([account, id]);
        const old = recorded.splice(0, recorded.length - KEPT_REQUESTS);
        for (const key of old)
          await writeRecord('requests', (store) => store.delete(key));
      },
    ),
    decryptVault(key, scope, 1, payload) as Promise<{ request: unknown }>,
  ]);
  return assistantOutboundSchema.parse(value.request);
}

function documentScope(account: string, course: string, id: string) {
  return `assistant/${account}/course/${course}/document/${id}`;
}

export async function listCourseDocuments(
  account: string,
  course: string,
  key: CryptoKey,
) {
  const db = await database();
  const records = await new Promise<CourseDocumentRecord[]>(
    (resolve, reject) => {
      const request = db
        .transaction('course-documents')
        .objectStore('course-documents')
        .index('course')
        .getAll([account, course]);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    },
  );
  const documents = await Promise.all(
    records.map(async ({ id, metadata }) => {
      const value = await decryptVault(
        key,
        `${documentScope(account, course, id)}/metadata`,
        1,
        metadata,
      );
      if (
        !value ||
        typeof value !== 'object' ||
        !('name' in value) ||
        typeof value.name !== 'string' ||
        !('addedAt' in value) ||
        typeof value.addedAt !== 'number'
      )
        throw new Error('Invalid encrypted document information.');
      return { id, name: value.name, addedAt: value.addedAt };
    }),
  );
  return documents.sort(
    (a, b) => a.addedAt - b.addedAt || a.id.localeCompare(b.id),
  );
}

export async function saveCourseDocument(
  account: string,
  course: string,
  key: CryptoKey,
  name: string,
  text: string,
  signal: AbortSignal,
  original?: Blob,
): Promise<CourseDocument> {
  const id = crypto.randomUUID();
  const scope = documentScope(account, course, id);
  const document = { id, name, addedAt: Date.now() };
  const record: CourseDocumentRecord = {
    id,
    account,
    course,
    metadata: await encryptVault(key, `${scope}/metadata`, 1, {
      name,
      addedAt: document.addedAt,
    }),
    text: await encryptVault(key, scope, 1, text),
    ...(original &&
      original.size <= KEPT_FILE && {
        file: await encryptVault(key, `${scope}/file`, 1, {
          type: original.type,
          data: vaultEncode(new Uint8Array(await original.arrayBuffer())),
        }),
      }),
  };
  signal.throwIfAborted();
  await writeRecord('course-documents', (store) =>
    store.add(record, [account, course, id]),
  );
  return document;
}

/** The file as it was added (base64url), or null if only its text is kept. */
export async function readCourseFile(
  account: string,
  course: string,
  key: CryptoKey,
  id: string,
) {
  const db = await database();
  const record = await new Promise<CourseDocumentRecord | undefined>(
    (resolve, reject) => {
      const request = db
        .transaction('course-documents')
        .objectStore('course-documents')
        .get([account, course, id]);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    },
  );
  if (!record?.file) return null;
  const file = (await decryptVault(
    key,
    `${documentScope(account, course, id)}/file`,
    1,
    record.file,
  )) as { type: string; data: string };
  return { type: file.type, data: file.data };
}

export async function removeCourseDocument(
  account: string,
  course: string,
  id: string,
) {
  await writeRecord('course-documents', (store) =>
    store.delete([account, course, id]),
  );
}

export async function readCourseDocumentForSend(
  account: string,
  course: string,
  key: CryptoKey,
  id: string,
) {
  const db = await database();
  const record = await new Promise<CourseDocumentRecord | undefined>(
    (resolve, reject) => {
      const request = db
        .transaction('course-documents')
        .objectStore('course-documents')
        .get([account, course, id]);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    },
  );
  if (!record) throw new Error('The selected document is no longer available.');
  const text = await decryptVault(
    key,
    documentScope(account, course, id),
    1,
    record.text,
  );
  if (typeof text !== 'string')
    throw new Error('Invalid encrypted document content.');
  return text;
}
