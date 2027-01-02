import { locked } from './page-sync';
import { z } from 'zod';
import {
  vaultSnapshotSchema,
  privateInboxSchema,
  privateExtensionTables,
  privateExtensionGrantSchema,
  extensionCacheKeySchema,
  privateDatabaseSchema,
  type VaultSnapshot,
  type PrivateDatabase,
  type VaultHeader,
  type Ciphertext,
} from '../../../packages/domain/src/private-vault';
import {
  createVaultKey,
  unlockVaultKey,
  encryptVault,
  decryptVault,
  createVaultInboxKeys,
  openVaultInbox,
  changeVaultPassword,
  vaultEncode,
} from '../../../packages/domain/src/vault-crypto';
import {
  sealStudyEnd,
  studySource,
} from '../../../packages/domain/src/study-signal';
import { apiTransport, ApiResponseError } from './api-transport';
import {
  databaseText,
  PrivateContentDatabase,
  sameDatabase,
} from './private-content-db';
import { privateContentApi } from './private-content-api';
import { readCachedVault, writeCachedVault } from './private-vault-store';
import {
  createChunkKey,
  openVaultChunks,
  openVaultManifest,
  sealVaultChunks,
} from '../../../packages/domain/src/vault-chunks';
import {
  vaultChunkSchema,
  vaultChunkIdSchema,
} from '../../../packages/domain/src/private-vault';
import {
  pruneVaultChunks,
  readVaultChunks,
  writeVaultChunks,
} from './private-chunk-store';
import { registerPrivateSession, lockPrivateSession } from './private-session';
const commandSchema = z.object({
  id: z.string().uuid(),
  path: z.string(),
  method: z.string(),
  body: z.unknown().optional(),
});
type Command = z.infer<typeof commandSchema>;
const journalSchema = z.object({
  commands: z.array(commandSchema),
  rejected: z.array(commandSchema).default([]),
  request: z
    .object({
      id: z.string().uuid(),
      expectedRevision: z.number().int(),
      header: vaultSnapshotSchema.shape.header,
      payload: vaultSnapshotSchema.shape.payload,
      chunks: z.array(vaultChunkSchema).optional(),
      liveChunks: z.array(vaultChunkIdSchema).optional(),
      response: z.unknown(),
    })
    .nullable(),
});
type Journal = z.infer<typeof journalSchema>;
const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
// A fresh random IV per encryption: the same IV and data is the same seal.
const sameCiphertext = (a: Ciphertext, b: Ciphertext) =>
  a.version === b.version && a.iv === b.iv && a.data === b.data;
/** Reads that never change anything, so several can share one sync. */
const PLAIN_READ =
  /^\/api\/(assistant|routines|applications|external|memory)\b/;
// Saving study time is safe to repeat and answers with the whole study
// history. A receipt of every checkpoint (one each 15 seconds) once made up
// nearly all of the account's stored data.
const REPEATABLE = new Set(['/api/pomodoro/intervals']);
const RECEIPTS = 2000;
/** Short answers are kept as they are; anything longer only as "done". */
const shortAnswer = (response: unknown) =>
  !response ||
  typeof response !== 'object' ||
  Object.values(response).every((value) => !value || typeof value !== 'object');
/** Receipts only keep a repeated command from being carried out twice. */
function tidyReceipts(database: PrivateContentDatabase) {
  const receipts = database.peekRows('_private_commands');
  if (
    receipts.length > RECEIPTS ||
    receipts.some((row) => !shortAnswer(row.response))
  )
    database.replace(
      '_private_commands',
      receipts
        .slice(-RECEIPTS)
        .map((row) =>
          shortAnswer(row.response) ? row : { ...row, response: { ok: true } },
        ),
    );
}
const makeSecret = () =>
  vaultEncode(crypto.getRandomValues(new Uint8Array(32)));
export class PrivateVaultController {
  private key: CryptoKey | null = null;
  private snapshot: VaultSnapshot | null = null;
  private base: PrivateDatabase | null = null;
  private journal: Journal = { commands: [], rejected: [], request: null };
  /** Chunk layout of the current snapshot; null for a single-ciphertext vault. */
  private chunks: { chunkKey: string; ids: string[] } | null = null;
  /** What the last revision sealed on this device holds, to skip reopening it. */
  private lastSealed: {
    manifest: Ciphertext;
    chunkKey: string;
    ids: string[];
    state: PrivateDatabase;
  } | null = null;
  private serial: Promise<unknown> = Promise.resolve();
  /** A read that waits for its turn; later ones are answered with it. */
  private nextRead: Promise<unknown> | null = null;
  private destroyed = false;
  private readonly extensionSession = crypto.randomUUID();
  private sentGrants = new Map<
    string,
    { signature: string; renewedAt: number }
  >();
  extensionWarning = '';
  error = '';
  pending = 0;
  listeners = new Set<() => void>();
  constructor(readonly account: string) {}
  /** Another number means other stored content; 0 while locked. */
  get revision() {
    return this.key ? (this.snapshot?.revision ?? 0) : 0;
  }
  /**
   * Answers a read from the decrypted copy on this device right away, with
   * this device's unsent changes applied, without waiting for the sync queue
   * or the server. Callers follow up with api() for the synced answer.
   */
  async peek(path: string): Promise<unknown> {
    if (!this.key || !this.base)
      throw new Error('Unlock encrypted content first');
    let state = this.base;
    for (const command of this.journal.commands)
      if (command.method !== 'GET')
        state = (await this.run(command, state)).state;
    return (
      await this.run({ id: crypto.randomUUID(), path, method: 'GET' }, state)
    ).response;
  }
  /**
   * Everything the account stores, for the "Your saved data" view: the
   * decrypted tables (only in this browser, with unsent changes applied) and
   * the encrypted form the server keeps.
   */
  async inspect() {
    if (!this.key || !this.base || !this.snapshot)
      throw new Error('Unlock encrypted content first.');
    let state = this.base;
    for (const command of this.journal.commands)
      if (command.method !== 'GET')
        state = (await this.run(command, state)).state;
    const tables = structuredClone(state.tables);
    // The inbox's private key is a secret, not content: never shown or exported.
    tables._inbox_crypto = (tables._inbox_crypto ?? []).map((row) => ({
      ...row,
      ...('privateKey' in row && { privateKey: '(hidden)' }),
      ...('studySecret' in row && { studySecret: '(hidden)' }),
    }));
    if (tables.assistant_mailbox)
      tables.assistant_mailbox = tables.assistant_mailbox.map((row) => ({
        ...row,
        password: '(hidden)',
      }));
    for (const name of ['assistant_apis', 'assistant_services'])
      if (tables[name])
        tables[name] = tables[name].map((row) => ({
          ...row,
          key: '(hidden)',
        }));
    if (tables.canva_connection)
      tables.canva_connection = tables.canva_connection.map((row) => ({
        ...row,
        access: '(hidden)',
        refresh: '(hidden)',
      }));
    return {
      tables,
      server: {
        revision: this.snapshot.revision,
        header: this.snapshot.header,
        payload: this.snapshot.payload,
        chunks: this.chunks?.ids.length ?? 0,
        unsentChanges: this.pending,
      },
    };
  }
  private changed() {
    // Reads are queued too, but only edits are "changes waiting to sync".
    this.pending = this.journal.commands.filter(
      (command) => command.method !== 'GET',
    ).length;
    for (const f of this.listeners) f();
  }
  private async request(path: string, method = 'GET', body?: unknown) {
    return apiTransport(path, method, body, this.account);
  }
  async load() {
    const cached = await readCachedVault(this.account);
    try {
      const { vault: remote, requiresEncryption } = z
        .object({
          vault: vaultSnapshotSchema.nullable(),
          requiresEncryption: z.boolean().default(false),
        })
        .parse(await this.request('/api/private-vault'));
      if (
        cached?.snapshot.active &&
        (!remote?.active || remote.revision < cached.snapshot.revision)
      )
        throw new Error(
          'The encrypted account version moved backwards. Local data is retained.',
        );
      return { remote, cached, requiresEncryption };
    } catch (e) {
      if (
        cached?.snapshot.active &&
        (e instanceof TypeError ||
          (e instanceof DOMException &&
            ['TimeoutError', 'AbortError'].includes(e.name)))
      )
        return { remote: cached.snapshot, cached, requiresEncryption: false };
      throw e;
    }
  }
  /** Fetches ciphertext chunks the device does not hold yet. */
  private async fetchChunks(ids: string[]) {
    const fetched: { id: string; payload: Ciphertext }[] = [];
    for (let start = 0; start < ids.length; start += 100) {
      const batch = z.object({ chunks: z.array(vaultChunkSchema) }).parse(
        await this.request('/api/private-vault/chunks', 'POST', {
          ids: ids.slice(start, start + 100),
        }),
      );
      fetched.push(...batch.chunks);
    }
    await writeVaultChunks(this.account, fetched);
    return fetched;
  }
  /** Decrypts and authenticates a snapshot in either storage layout. */
  private async openSnapshot(
    key: CryptoKey,
    snapshot: Pick<VaultSnapshot, 'revision' | 'header' | 'payload'>,
  ) {
    if (snapshot.header.layout !== 'chunks/v1')
      return {
        content: privateDatabaseSchema.parse(
          await decryptVault(
            key,
            this.account,
            snapshot.revision,
            snapshot.payload,
          ),
        ),
        chunks: null,
      };
    const manifest = await openVaultManifest(
      key,
      this.account,
      snapshot.revision,
      snapshot.payload,
    );
    const stored = await readVaultChunks(this.account, manifest.chunks);
    const missing = [...new Set(manifest.chunks)].filter(
      (id) => !stored.has(id),
    );
    if (missing.length)
      for (const chunk of await this.fetchChunks(missing))
        stored.set(chunk.id, chunk.payload);
    return {
      content: privateDatabaseSchema.parse(
        await openVaultChunks(
          key,
          this.account,
          manifest.chunkKey,
          manifest.chunks,
          stored,
        ),
      ),
      chunks: { chunkKey: manifest.chunkKey, ids: manifest.chunks },
    };
  }
  /** Encrypts a new revision, carrying only chunks the server does not hold. */
  private async sealSnapshot(
    key: CryptoKey,
    revision: number,
    header: VaultHeader,
    state: PrivateDatabase,
  ) {
    const chunkKey = this.chunks?.chunkKey ?? createChunkKey();
    const sealed = await sealVaultChunks(
      key,
      this.account,
      revision,
      state,
      chunkKey,
      new Set(this.chunks?.ids ?? []),
      databaseText(state),
    );
    this.lastSealed = {
      manifest: sealed.manifest,
      chunkKey,
      ids: sealed.ids,
      state,
    };
    // Cache locally first so verifying the saved revision needs no download.
    await writeVaultChunks(this.account, sealed.added);
    return {
      header: { ...header, layout: 'chunks/v1' as const },
      payload: sealed.manifest,
      chunks: sealed.added,
      liveChunks: sealed.ids,
    };
  }
  private adoptChunks(chunks: { chunkKey: string; ids: string[] } | null) {
    this.chunks = chunks;
    if (chunks)
      void pruneVaultChunks(this.account, new Set(chunks.ids)).catch(() => {});
  }
  async unlock(
    password: string,
    snapshot: VaultSnapshot,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const key = await unlockVaultKey(this.account, password, snapshot.header);
    await this.unlockWithKey(key, snapshot, signal);
  }
  /** Opens the vault with an already unwrapped key, e.g. one kept on this device. */
  async unlockWithKey(
    key: CryptoKey,
    snapshot: VaultSnapshot,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const opened = await this.openSnapshot(key, snapshot);
    const finish = async () => {
      const cached = await readCachedVault(this.account);
      let chosen = snapshot,
        { content, chunks } = opened;
      if (cached && cached.snapshot.revision > snapshot.revision) {
        chosen = cached.snapshot;
        ({ content, chunks } = await this.openSnapshot(key, chosen));
      }
      const privateKey = content.tables._inbox_crypto?.[0]?.privateKey as
        JsonWebKey | undefined;
      if (
        chosen.header.inboxPublicKey &&
        privateKey?.n !== chosen.header.inboxPublicKey.n
      )
        throw new Error(
          'The upload key does not match the authenticated encrypted content.',
        );
      const journal = cached
        ? journalSchema.parse(
            await decryptVault(
              key,
              this.account,
              cached.snapshot.revision,
              cached.journal,
              'journal',
            ),
          )
        : { commands: [], rejected: [], request: null };
      signal?.throwIfAborted();
      this.destroyed = false;
      this.key = key;
      this.snapshot = chosen;
      this.base = content;
      this.adoptChunks(chunks);
      this.journal = journal;
      await this.checkpoint();
      signal?.throwIfAborted();
      registerPrivateSession(this.account, key, (path, method, body) =>
        this.api(path, method, body),
      );
      this.changed();
    };
    await this.exclusive(finish);
  }
  async create(password: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const legacy = z
      .object({ database: privateDatabaseSchema, fingerprint: z.string() })
      .parse(await this.request('/api/private-vault/legacy'));
    const existing = z
      .object({ vault: vaultSnapshotSchema.nullable() })
      .parse(await this.request('/api/private-vault')).vault;
    if (existing?.active)
      throw new Error(
        'This account is already encrypted. Unlock it with its encryption password.',
      );
    const revision = (existing?.revision ?? 0) + 1;
    const { key, header } = await createVaultKey(this.account, password);
    const inboxKeys = await createVaultInboxKeys();
    header.inboxPublicKey = inboxKeys.publicKey as NonNullable<
      VaultHeader['inboxPublicKey']
    >;
    legacy.database.tables._inbox_crypto = [
      {
        privateKey: inboxKeys.privateKey,
        extensionCacheKey: makeSecret(),
      },
    ];
    const payload = await encryptVault(
      key,
      this.account,
      revision,
      legacy.database,
    );
    // Verify serialization and authentication locally before uploading the migration candidate.
    if (
      !equal(
        await decryptVault(key, this.account, revision, payload),
        legacy.database,
      )
    )
      throw new Error('Encryption verification failed');
    signal?.throwIfAborted();
    const written = vaultSnapshotSchema.parse(
      await this.request('/api/private-vault', 'PUT', {
        requestId: crypto.randomUUID(),
        expectedRevision: revision - 1,
        initializing: true,
        header,
        payload,
      }),
    );
    // Read back and authenticate the stored ciphertext before permitting deletion of legacy rows.
    const readBack = z
      .object({ vault: vaultSnapshotSchema })
      .parse(await this.request('/api/private-vault')).vault;
    if (
      readBack.revision !== written.revision ||
      !equal(
        await decryptVault(
          key,
          this.account,
          readBack.revision,
          readBack.payload,
        ),
        legacy.database,
      )
    )
      throw new Error(
        'The encrypted backup could not be verified. Original content is retained.',
      );
    signal?.throwIfAborted();
    const activated = vaultSnapshotSchema.parse(
      await this.request('/api/private-vault/activate', 'POST', {
        revision: written.revision,
        fingerprint: legacy.fingerprint,
      }),
    );
    if (!activated.active)
      throw new Error('Encrypted account activation was not confirmed.');
    // Share the same cross-tab checkpoint lock as a normal unlock. Another tab
    // may already have saved a newer encrypted revision after activation.
    await this.unlock(password, activated, signal);
  }
  lock() {
    this.destroyed = true;
    this.key = null;
    this.base = null;
    this.snapshot = null;
    this.chunks = null;
    this.lastSealed = null;
    this.journal = { commands: [], rejected: [], request: null };
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage)
      for (const id of this.sentGrants.keys()) {
        void chrome.runtime
          .sendMessage(id, {
            kind: 'back-on-track/private-lock',
            accountId: this.account,
            session: this.extensionSession,
          })
          .catch(() => {});
      }
    this.sentGrants.clear();
    lockPrivateSession(this.account);
    this.changed();
  }
  private async checkpoint() {
    if (!this.key || !this.snapshot)
      throw new Error('Encrypted content is locked');
    await writeCachedVault(this.account, {
      snapshot: this.snapshot,
      journal: await encryptVault(
        this.key,
        this.account,
        this.snapshot.revision,
        this.journal,
        'journal',
      ),
    });
  }
  private async run(command: Command, base: PrivateDatabase) {
    const database = PrivateContentDatabase.from(this.account, base);
    const previous = database
      .peekRows('_private_commands')
      .find((r) => r.id === command.id);
    if (previous)
      return {
        state: database.state,
        response: structuredClone(previous.response),
      };
    let response: unknown;
    if (command.path === '/_private/extension-cache-key') {
      const inbox = database.rows('_inbox_crypto')[0];
      if (!inbox) throw new Error('The encrypted inbox is unavailable.');
      inbox.extensionCacheKey ??= extensionCacheKeySchema.parse(command.body);
      response = { ok: true };
    } else if (command.path === '/_private/study-secret') {
      const inbox = database.rows('_inbox_crypto')[0];
      if (!inbox) throw new Error('The encrypted inbox is unavailable.');
      // Whichever device asked first; the others take over its secret.
      inbox.studySecret ??= extensionCacheKeySchema.parse(command.body);
      response = { ok: true };
    } else {
      response = await privateContentApi(
        database,
        command.path,
        command.method,
        command.body,
      );
    }
    if (command.method !== 'GET' && !sameDatabase(database.state, base)) {
      const { body } = command;
      if (
        !REPEATABLE.has(command.path) &&
        !(body && typeof body === 'object' && 'requestId' in body)
      )
        database.put('_private_commands', { id: command.id, response });
      tidyReceipts(database);
    }
    return { state: database.state, response };
  }
  private async updateRemote() {
    if (!this.key || !this.snapshot)
      throw new Error('Encrypted content is locked');
    const known = this.snapshot.revision;
    const fetched = z
      .union([
        z.object({
          vault: vaultSnapshotSchema.pick({ revision: true, active: true }),
          unchanged: z.literal(true),
        }),
        z.object({ vault: vaultSnapshotSchema }),
      ])
      .parse(await this.request(`/api/private-vault?known=${known}&lean=1`));
    if ('unchanged' in fetched) {
      // The server confirmed this exact revision; nothing to download.
      if (fetched.vault.revision !== known)
        throw new Error('The encrypted server version check was inconsistent.');
      if (!fetched.vault.active)
        throw new Error(
          'Encrypted storage cannot downgrade to readable storage.',
        );
      return;
    }
    const response = fetched.vault;
    if (response.revision < this.snapshot.revision)
      throw new Error(
        'The encrypted server version moved backwards; local content is retained.',
      );
    if (!response.active)
      throw new Error(
        'Encrypted storage cannot downgrade to readable storage.',
      );
    if (response.revision > this.snapshot.revision) {
      const opened = await this.openSnapshot(this.key, response);
      const incoming = opened.content;
      const key = incoming.tables._inbox_crypto?.[0]?.privateKey as
        JsonWebKey | undefined;
      if (
        response.header.inboxPublicKey &&
        key?.n !== response.header.inboxPublicKey.n
      )
        throw new Error('The encrypted upload key does not match the account.');
      this.base = incoming;
      this.snapshot = response;
      this.adoptChunks(opened.chunks);
    }
  }
  private async drain(targetId: string) {
    if (!this.key || !this.snapshot || !this.base)
      throw new Error('Encrypted content is locked');
    await this.updateRemote();
    const inbox = z
      .object({
        messages: z.array(
          z.object({ id: z.string(), payload: privateInboxSchema }),
        ),
      })
      .parse(await this.request('/api/private-inbox'));
    const privateKey = this.base.tables._inbox_crypto?.[0]?.privateKey as
      JsonWebKey | undefined;
    for (const message of [...inbox.messages].reverse()) {
      if (this.journal.commands.some((c) => c.id === message.id)) continue;
      let operation: unknown;
      try {
        if (!privateKey) throw new Error('Missing upload key');
        operation = await openVaultInbox(
          this.account,
          message.payload,
          privateKey,
        );
      } catch {
        operation = { invalid: true };
      }
      this.journal.commands.unshift({
        id: message.id,
        path: '/_private/inbox',
        method: 'POST',
        body: { id: message.id, operation, envelope: message.payload },
      });
    }
    if (inbox.messages.length) await this.checkpoint();
    let response: unknown;
    for (
      let attempt = 0;
      this.journal.commands.length && attempt < 200;
      attempt++
    ) {
      const command = this.journal.commands[0]!;
      let applied: Awaited<ReturnType<PrivateVaultController['run']>>;
      try {
        applied = await this.run(command, this.base);
      } catch (e) {
        const status =
          e && typeof e === 'object' && 'status' in e
            ? Number(e.status)
            : e instanceof z.ZodError
              ? 400
              : 0;
        if (status === 400 || status === 409) {
          this.journal.commands.shift();
          this.journal.rejected.push(command);
          this.journal.request = null;
          await this.checkpoint();
          this.changed();
          throw new ApiResponseError(
            status,
            e instanceof Error
              ? e.message
              : 'Encrypted edit was rejected and retained locally.',
          );
        }
        throw e;
      }
      if (sameDatabase(applied.state, this.base)) {
        this.journal.commands.shift();
        this.journal.request = null;
        if (command.id === targetId) response = applied.response;
        await this.checkpoint();
        continue;
      }
      let request = this.journal.request;
      if (!request || request.expectedRevision !== this.snapshot.revision) {
        request = {
          id: crypto.randomUUID(),
          expectedRevision: this.snapshot.revision,
          ...(await this.sealSnapshot(
            this.key,
            this.snapshot.revision + 1,
            this.snapshot.header,
            applied.state,
          )),
          response: applied.response,
        };
        this.journal.request = request;
        await this.checkpoint();
      }
      try {
        const saved = vaultSnapshotSchema.parse(
          await this.request('/api/private-vault', 'PUT', {
            requestId: request.id,
            expectedRevision: request.expectedRevision,
            header: request.header,
            payload: request.payload,
            ...(request.liveChunks && {
              chunks: request.chunks ?? [],
              liveChunks: request.liveChunks,
            }),
          }),
        );
        // The server stored exactly the manifest sealed here from this
        // state: no need to decrypt every chunk again to learn its content.
        const sealed = this.lastSealed;
        const opened =
          sealed &&
          saved.header.layout === 'chunks/v1' &&
          sameCiphertext(saved.payload, request.payload) &&
          sameCiphertext(sealed.manifest, request.payload) &&
          saved.revision === request.expectedRevision + 1
            ? {
                content: sealed.state,
                chunks: { chunkKey: sealed.chunkKey, ids: sealed.ids },
              }
            : await this.openSnapshot(this.key, saved);
        this.lastSealed = null;
        this.snapshot = saved;
        this.base = opened.content;
        this.adoptChunks(opened.chunks);
        this.journal.commands.shift();
        this.journal.request = null;
        if (command.id === targetId) response = request.response;
        await this.checkpoint();
      } catch (e) {
        if (e instanceof ApiResponseError && e.status === 409) {
          await this.updateRemote();
          this.journal.request = null;
          await this.checkpoint();
          continue;
        }
        throw e;
      }
    }
    const received = this.base.tables._inbox_receipts ?? [];
    const acknowledged = inbox.messages
      .filter((m) => received.some((r) => r.id === m.id))
      .map((m) => m.id);
    if (acknowledged.length)
      await this.request('/api/private-inbox', 'DELETE', { ids: acknowledged });
    this.changed();
    if (this.journal.commands.length)
      throw new Error('Encrypted updates are still waiting to synchronize');
    return response;
  }
  api(path: string, method: string, body?: unknown): Promise<unknown> {
    if (path === '/api/notifications/test' && method === 'POST') {
      const preferences = this.base?.tables.ilias_integrations?.[0]
        ?.notifications as { enabled?: boolean; push?: boolean } | undefined;
      if (!preferences?.enabled || !preferences.push)
        return Promise.reject(
          new ApiResponseError(409, 'Enable push notifications first.'),
        );
      return this.request('/api/private-vault/push-test', 'POST', {});
    }
    if (path === '/api/devices' || path === '/api/integration/connections')
      return this.infrastructure(path, method, body);
    if (path === '/api/study-time') return this.studyTime(method, body);
    // Reminder time only, no content: kept readable on the server.
    if (path === '/api/reminders') return this.request(path, method, body);
    const plain = method === 'GET' && PLAIN_READ.test(path);
    // Each sync asks the server twice. A page opens many lists at once, and
    // a question then waited for all of them, one after the other.
    if (plain && this.nextRead)
      return this.nextRead.catch(() => {}).then(() => this.peek(path));
    const job = async () => {
      if (plain) this.nextRead = null;
      if (this.destroyed || !this.key || !this.base || !this.snapshot)
        throw new Error('Unlock encrypted content first');
      const shared = await readCachedVault(this.account);
      if (shared && shared.snapshot.revision >= this.snapshot.revision) {
        this.journal = journalSchema.parse(
          await decryptVault(
            this.key,
            this.account,
            shared.snapshot.revision,
            shared.journal,
            'journal',
          ),
        );
        // Usually no other tab saved anything: the very same sealed revision
        // is already open here, and decrypting all of it again for every
        // read and write made the app stutter.
        if (
          shared.snapshot.revision !== this.snapshot.revision ||
          !sameCiphertext(shared.snapshot.payload, this.snapshot.payload)
        ) {
          const opened = await this.openSnapshot(this.key, shared.snapshot);
          this.snapshot = shared.snapshot;
          this.base = opened.content;
          this.adoptChunks(opened.chunks);
        }
      }
      if (
        navigator.onLine &&
        method === 'GET' &&
        ['/api/workspace', '/api/integration'].includes(path)
      ) {
        const metadata = await this.request('/api/private-vault/metadata');
        const command = {
          id: crypto.randomUUID(),
          path: '/_private/metadata',
          method: 'POST',
          body: metadata,
        };
        const updated = await this.run(command, this.base);
        if (!sameDatabase(updated.state, this.base))
          this.journal.commands.push(command);
      }
      const existing = this.journal.commands.find(
        (c) => c.path === path && c.method === method && equal(c.body, body),
      );
      const command = existing ?? {
        id: crypto.randomUUID(),
        path,
        method,
        body,
      };
      if (!existing) {
        this.journal.commands.push(command);
        await this.checkpoint();
        this.changed();
      }
      try {
        if (!navigator.onLine)
          throw new Error(
            'Encrypted changes are saved locally; synchronization will resume online.',
          );
        const result = await this.drain(command.id);
        this.error = '';
        await this.publishExtensionConfiguration();
        return result;
      } catch (e) {
        this.error =
          e instanceof Error ? e.message : 'Encrypted synchronization failed';
        this.changed();
        if (method === 'GET') {
          let state = this.base;
          let response: unknown;
          for (const queued of this.journal.commands) {
            const next = await this.run(queued, state);
            state = next.state;
            if (queued.id === command.id) response = next.response;
          }
          return response;
        }
        throw e;
      }
    };
    const result = this.inTurn(job);
    // What is read after a change has to include it.
    this.nextRead = plain ? result : null;
    return result;
  }
  /** PUT seals the end of the study time for phones; GET tells a phone how to read it. */
  private async studyTime(method: string, body?: unknown) {
    const secret = () => this.base?.tables._inbox_crypto?.[0]?.studySecret;
    if (!secret())
      await this.api('/_private/study-secret', 'POST', makeSecret());
    const source = await studySource(extensionCacheKeySchema.parse(secret()));
    if (method === 'GET') return source;
    const { until } = z
      .object({ until: z.number().int().min(0) })
      .strict()
      .parse(body);
    return this.request('/api/study-time', 'PUT', {
      reader: source.reader,
      content: await sealStudyEnd(source, until),
    });
  }
  /** No other tab of this browser changes the vault meanwhile. */
  private exclusive<T>(job: () => Promise<T>) {
    return locked(`bot:private-vault:${this.account}`, job);
  }
  /** After everything already asked of this vault, failed or not. */
  private inTurn<T>(job: () => Promise<T>): Promise<T> {
    const run = () => this.exclusive(job);
    const result = this.serial.then(run, run);
    this.serial = result.catch(() => {});
    return result;
  }
  private async publishExtensionConfiguration() {
    if (
      !this.base ||
      !this.snapshot?.header.inboxPublicKey ||
      typeof chrome === 'undefined' ||
      !chrome.runtime?.sendMessage
    )
      return;
    const connections = (this.base.tables.extension_connections ?? []).filter(
      (row): row is typeof row & { extension_id: string } =>
        !row.revoked && typeof row.extension_id === 'string',
    );
    if (!connections.length) return;
    if (!this.base.tables._inbox_crypto?.[0]?.extensionCacheKey) {
      const command = {
        id: crypto.randomUUID(),
        path: '/_private/extension-cache-key',
        method: 'POST',
        body: makeSecret(),
      };
      this.journal.commands.push(command);
      await this.checkpoint();
      await this.drain(command.id);
    }
    if (this.destroyed || !this.base || !this.snapshot?.header.inboxPublicKey)
      return;
    const cacheKey = extensionCacheKeySchema.parse(
      this.base.tables._inbox_crypto?.[0]?.extensionCacheKey,
    );
    const tableEntries = privateExtensionTables.map((name) => [
      name,
      structuredClone(this.base!.tables[name] ?? []),
    ]);
    const database = {
      version: 1 as const,
      tables: Object.fromEntries(tableEntries),
    };
    for (const connection of connections) {
      const id = connection.extension_id,
        signature = JSON.stringify({
          database,
          publicKey: this.snapshot.header.inboxPublicKey,
        });
      const previous = this.sentGrants.get(id);
      if (
        previous?.signature === signature &&
        Date.now() - previous.renewedAt < 30_000
      )
        continue;
      const data = privateExtensionGrantSchema.parse({
        kind: 'back-on-track/private-config',
        version: 1,
        nonce: crypto.randomUUID(),
        session: this.extensionSession,
        accountId: this.account,
        cacheKey,
        publicKey: this.snapshot.header.inboxPublicKey,
        database,
      });
      try {
        if (this.destroyed) return;
        this.sentGrants.set(id, { signature, renewedAt: Date.now() });
        const response = (await chrome.runtime.sendMessage(id, data)) as
          { ok?: boolean; nonce?: string } | undefined;
        if (!response?.ok || response.nonce !== data.nonce)
          throw new Error(
            'Encrypted extension configuration was not accepted.',
          );
        this.extensionWarning = '';
      } catch {
        this.sentGrants.delete(id);
        this.extensionWarning =
          'Reload the updated Back on Track extension, pair it with this account, then return to this unlocked page to enable encrypted uploads.';
      }
    }
    this.changed();
  }
  private async infrastructure(path: string, method: string, body?: unknown) {
    if (!this.key) throw new Error('Unlock encrypted content first');
    const input =
      body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const outgoing =
      typeof input.label === 'string'
        ? {
            ...input,
            label:
              path === '/api/devices'
                ? 'Encrypted device'
                : 'Encrypted connection',
          }
        : body;
    const result = await this.request(path, method, outgoing);
    const metadata = (await this.request(
      '/api/private-vault/metadata',
    )) as Record<string, unknown>;
    await this.api('/_private/metadata', 'POST', {
      ...metadata,
      alias:
        typeof input.label === 'string'
          ? {
              path,
              label: input.label,
              id: (result as { id?: string }).id,
              extensionId: input.extensionId,
            }
          : null,
    });
    return result;
  }
  async changePassword(oldPassword: string, newPassword: string) {
    await this.retry();
    const run = async () => {
      if (!this.key || !this.snapshot || !this.base)
        throw new Error('Unlock encrypted content first.');
      await this.updateRemote();
      const header = await changeVaultPassword(
        this.account,
        oldPassword,
        newPassword,
        this.snapshot.header,
      );
      const sealed = await this.sealSnapshot(
        this.key,
        this.snapshot.revision + 1,
        header,
        this.base,
      );
      const saved = vaultSnapshotSchema.parse(
        await this.request('/api/private-vault', 'PUT', {
          requestId: crypto.randomUUID(),
          expectedRevision: this.snapshot.revision,
          ...sealed,
        }),
      );
      const opened = await this.openSnapshot(this.key, saved);
      this.snapshot = saved;
      this.adoptChunks(opened.chunks);
      await this.checkpoint();
      this.changed();
    };
    await this.inTurn(run);
  }
  /** Encrypted recovery copy: cached snapshot, journal and its ciphertext chunks. */
  async recoveryCopy() {
    const cached = await readCachedVault(this.account);
    const ids = this.chunks?.ids ?? [];
    const stored = await readVaultChunks(this.account, ids);
    const missing = [...new Set(ids)].filter((id) => !stored.has(id));
    if (missing.length)
      for (const chunk of await this.fetchChunks(missing))
        stored.set(chunk.id, chunk.payload);
    return {
      cached,
      chunks: [...stored].map(([id, payload]) => ({ id, payload })),
    };
  }
  get rejectedCount() {
    return this.journal.rejected.length;
  }
  get rejectedImports() {
    return this.base?.tables._rejected_imports?.length ?? 0;
  }
  async retry() {
    return this.api('/api/workspace', 'GET');
  }
  get unlocked() {
    return this.key !== null;
  }
  get localEncryptionKey() {
    return this.key;
  }
  get header(): VaultHeader | null {
    return this.snapshot?.header ?? null;
  }
  get encryptedSnapshot(): { revision: number; payload: Ciphertext } | null {
    return this.snapshot;
  }
}
