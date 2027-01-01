// What an experiment starts from: a copy of documents, memory and chats, kept
// in the vault. Each run works on its own throwaway copy of it, so whatever
// it writes never reaches the real data.
import { strFromU8, strToU8, unzlibSync, zlibSync } from 'fflate';
import { z } from 'zod';
import type { AgentScope } from '../../../packages/domain/src/agent-scope';
import type { Project } from '../../../packages/domain/src/index';
import type { TestTask } from '../../../packages/domain/src/experiment';
import { stateSchema } from './experiment-states';
import {
  webSourceSchema,
  type WebSource,
} from '../../../packages/domain/src/web-search';
import {
  linkedPageSchema,
  pageLinkSchema,
} from '../../../packages/domain/src/web-links';
import {
  listCourseDocuments,
  readCourseDocumentForSend,
} from './assistant-store';
import { documentPlace } from './document-place';
import { privateContentApi } from './private-content-api';
import { PrivateContentDatabase } from './private-content-db';
import type { PrivateVaultController } from './private-vault-controller';
import type { ReadPage } from './read-links';

/** What the assistant can reach of the vault, and nothing else of it. */
const TABLES = [
  ...['memory_notes', 'knowledge_notes', 'external_knowledge'],
  ...['external_memory', 'external_chats', 'external_settings'],
  ...['assistant_chats', 'assistant_chats_newer', 'assistant_questions'],
  ...['assistant_mails', 'assistant_mailbox'],
];
export type Place = { scope: string; name: string };
export type SavedState = {
  tables: Record<string, Record<string, unknown>[]>;
  /** By place. */
  documents: Record<string, { id: string; name: string; text: string }[]>;
  projects: Project[];
  workspaces: Place[];
  today: string;
};

export async function takeState(options: {
  vault: PrivateVaultController;
  key: CryptoKey;
  tasks: TestTask[];
  projects: Project[];
  workspaces: Place[];
  today: string;
}): Promise<SavedState> {
  const { vault, key, tasks, projects, workspaces, today } = options;
  // Passwords and keys are left out by inspect().
  const { tables } = await vault.inspect();
  const scopes = [...new Set(tasks.map(({ scope }) => scope))];
  const documents = await Promise.all(
    scopes.map(async (scope) => {
      const place = documentPlace(scope);
      const all = await listCourseDocuments(vault.account, place, key);
      return [
        scope,
        await Promise.all(
          all.map(async ({ id, name }) => ({
            ...{ id, name },
            text: await readCourseDocumentForSend(
              ...([vault.account, place, key, id] as const),
            ),
          })),
        ),
      ] as const;
    }),
  );
  return {
    tables: Object.fromEntries(
      TABLES.map((name) => [
        name,
        structuredClone((tables[name] ?? []) as Record<string, unknown>[]),
      ]),
    ),
    documents: Object.fromEntries(documents),
    ...{ projects, workspaces, today },
  };
}

/** The chat a task comes from ends before its question. */
function beforeTask(rows: Record<string, unknown>[], task: TestTask) {
  const { source } = task;
  if (!source) return rows;
  return rows.flatMap((row) => {
    if (row.id !== source.chat) return [row];
    const turns = (row.turns as unknown[]).slice(0, source.turn);
    return turns.length ? [{ ...row, turns }] : [];
  });
}
/** A vault of its own for one run, in memory only. */
export function throwawayVault(
  account: string,
  state: SavedState,
  task: TestTask,
) {
  const tables = structuredClone(state.tables);
  for (const name of ['assistant_chats', 'assistant_chats_newer'])
    tables[name] = beforeTask(tables[name] ?? [], task);
  const database = new PrivateContentDatabase(account, { version: 1, tables });
  const api = (path: string, method = 'GET', body?: unknown) =>
    privateContentApi(database, path, method, body);
  return {
    ...{ account, unlocked: true, revision: 1, listeners: new Set() },
    ...{ api, peek: (path: string) => api(path) },
  } as unknown as PrivateVaultController;
}

/** Results from the web, by what was asked. */
export type WebTape = {
  searches: Record<string, WebSource[]>;
  pages: Record<string, ReadPage>;
};
const tapeSchema = z.object({
  searches: z.record(z.string(), z.array(webSourceSchema)),
  pages: z.record(
    z.string(),
    linkedPageSchema.extend({ links: z.array(pageLinkSchema).optional() }),
  ),
});
export const emptyTape = (): WebTape => ({ searches: {}, pages: {} });

/** A way into the web for the assistant (agent-loop.ts). */
export type WebAccess = {
  ids: string[];
  search: (query: string, signal: AbortSignal) => Promise<WebSource[]>;
  read: (
    urls: string[],
    signal: AbortSignal,
  ) => Promise<{
    pages: ReadPage[];
    failed: { url: string; reason: string }[];
  }>;
};
/** Answers from what earlier runs found; only the rest is read anew. */
export function onTape(tape: WebTape, real: WebAccess) {
  const count = { reused: 0, fresh: 0 };
  const access: WebAccess = {
    ids: real.ids,
    async search(query, signal) {
      const known = Object.hasOwn(tape.searches, query)
        ? tape.searches[query]
        : undefined;
      if (known) {
        count.reused++;
        return structuredClone(known);
      }
      count.fresh++;
      return (tape.searches[query] = await real.search(query, signal));
    },
    async read(urls, signal) {
      const known = urls.filter((url) => Object.hasOwn(tape.pages, url));
      const missing = urls.filter((url) => !known.includes(url));
      count.reused += known.length;
      count.fresh += missing.length;
      const { pages, failed } = missing.length
        ? await real.read(missing, signal)
        : { pages: [], failed: [] };
      // A page can lead to another address: it is found under both.
      pages.forEach((page) => {
        tape.pages[page.url] = page;
        if (missing.length === 1) tape.pages[missing[0]!] = page;
      });
      return {
        pages: [
          ...known.map((url) => structuredClone(tape.pages[url]!)),
          ...pages,
        ],
        failed,
      };
    },
  };
  return { access, count };
}

const PATH = '/api/experiments/states';
/** Larger ones stay in this tab: the vault is sent to every device. */
const MOST = 2_500_000;
const pack = (value: unknown) => {
  const bytes = zlibSync(strToU8(JSON.stringify(value)));
  let text = '';
  for (let at = 0; at < bytes.length; at += 32_768)
    text += String.fromCharCode(...bytes.subarray(at, at + 32_768));
  return btoa(text);
};
const unpack = (packed: string): unknown =>
  JSON.parse(
    strFromU8(
      unzlibSync(Uint8Array.from(atob(packed), (char) => char.charCodeAt(0))),
    ),
  );
const webOf = (experiment: string) => `${experiment}:web`;
async function store(
  vault: PrivateVaultController,
  id: string,
  value: unknown,
) {
  const packed = pack(value);
  if (packed.length > MOST) return false;
  await vault.api(PATH, 'PUT', [
    { id, packed, savedAt: new Date().toISOString() },
  ]);
  return true;
}
export const keepState = (
  vault: PrivateVaultController,
  experiment: string,
  state: SavedState,
) => store(vault, experiment, state);
export const keepTape = (
  vault: PrivateVaultController,
  experiment: string,
  tape: WebTape,
) => store(vault, webOf(experiment), tape);
/** Null when it was too large or had to make room for newer ones. */
export async function savedState(
  vault: PrivateVaultController,
  experiment: string,
): Promise<{ state: SavedState; tape: WebTape } | null> {
  const { states } = z
    .object({ states: z.array(stateSchema) })
    .parse(await vault.api(PATH, 'GET'));
  const find = (id: string) => states.find((one) => one.id === id)?.packed;
  const packed = find(experiment);
  if (!packed) return null;
  const web = find(webOf(experiment));
  const tape = web ? tapeSchema.safeParse(unpack(web)) : null;
  return {
    state: unpack(packed) as SavedState,
    tape: tape?.success ? tape.data : emptyTape(),
  };
}
export async function forgetState(
  vault: PrivateVaultController,
  experiment: string,
) {
  for (const id of [experiment, webOf(experiment)])
    await vault.api(PATH, 'DELETE', { id });
}

/** The documents a task is asked with; null when some are not here. */
export function documentsOf(
  state: SavedState,
  { scope, documents }: { scope: AgentScope; documents: string[] | null },
) {
  const all = state.documents[scope] ?? [];
  const chosen = documents
    ? all.filter(({ id }) => documents.includes(id))
    : all;
  return documents && chosen.length < documents.length ? null : chosen;
}
