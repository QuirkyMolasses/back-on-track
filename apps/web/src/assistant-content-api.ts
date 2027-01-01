// What the assistant stores in the encrypted vault: chats, notes, questions,
// emails, applications and the results of routines.
import { z } from 'zod';
import {
  aiServiceSchema,
  earlierPrivatemode,
} from '../../../packages/domain/src/ai-connection';
import { assistantQuestionSchema } from '../../../packages/domain/src/agent-plans';
import { longDocument } from '../../../packages/domain/src/agent-document';
import {
  APPLICATIONS,
  applicationDraftSchema,
  applicationSchema,
} from '../../../packages/domain/src/applications';
import {
  ASSISTANT_CHAT_TURNS,
  assistantChatSchema,
  chatMarkSchema,
  keepChats,
  mergeTurns,
  newerChat,
  type AssistantChat,
} from '../../../packages/domain/src/assistant-chats';
import {
  EXTERNAL,
  externalChangeSchema,
  externalChatSchema,
  externalMemorySchema,
  externalSettingsSchema,
  keepExternalChats,
} from '../../../packages/domain/src/external-agent';
import { GOAL, wishSchema } from '../../../packages/domain/src/goal-work';
import {
  MEMORY,
  memoryNote,
  memoryNoteSchema,
} from '../../../packages/domain/src/memory';
import {
  assistantMailSchema,
  MAIL,
  mailboxSchema,
} from '../../../packages/domain/src/mail';
import { contextChoiceSchema } from '../../../packages/domain/src/decision';
import { stateList } from './experiment-states';
import {
  EXPERIMENT,
  experimentRunSchema,
  experimentSchema,
  ratingSchema,
  testTaskSchema,
  variantSchema,
} from '../../../packages/domain/src/experiment';
import { cacheSaltSchema } from './cache-salt';
import { modelPriceSchema } from '../../../packages/domain/src/measure';
import { modelUsageSchema } from '../../../packages/domain/src/model-usage';
import { pendingWorkSchema } from '../../../packages/domain/src/pending-work';
import {
  keptRuns,
  routinePageSchema,
  routineRunSchema,
} from '../../../packages/domain/src/project-routines';
import type { PrivateContentDatabase } from './private-content-db';

type Row = Record<string, unknown>;
const oneId = z.strictObject({ id: z.uuid() });
/** What the assistant noted before December 2026, in either of its forms. */
const earlierNoteSchema = z.strictObject({
  id: z.string().min(1).max(60),
  title: z.string().min(1).max(140).optional(),
  text: z.string().min(1).max(MEMORY.text),
  links: z
    .array(z.strictObject({ to: z.string(), why: z.string().max(200) }))
    .optional(),
  sources: z.array(z.string().max(2_000)).max(3).optional(),
  savedAt: z.iso.datetime(),
});

/**
 * One table of the assistant. What is written here goes through `write`: rows
 * this version cannot read, saved by a newer one that was taken back or by a
 * newer tab, stay as they are until a version that knows them returns.
 */
function tableOf<T>(
  database: PrivateContentDatabase,
  table: string,
  schema: z.ZodType<T>,
) {
  const sorted = () => {
    const read: T[] = [];
    const unread: Row[] = [];
    for (const row of database.peekRows(table)) {
      const parsed = schema.safeParse(row);
      if (parsed.success) read.push(parsed.data);
      else unread.push(row as Row);
    }
    return { read, unread };
  };
  return {
    read: () => sorted().read,
    /** Everything readable from now on; `gone` is deleted in any form. */
    write(rows: T[], gone?: string) {
      const ids = new Set([gone, ...rows.map((row) => (row as Row).id)]);
      database.replace(table, [
        ...(rows as Row[]),
        ...sorted()
          .unread.filter(({ id }) => id === undefined || !ids.has(id as string))
          .slice(0, UNREAD),
      ]);
    },
  };
}
/** Unreadable rows kept per table, so that they cannot pile up for ever. */
const UNREAD = 500;

/** The entries that `changed` does not bring in a newer form. */
const without = <T extends { id: string }>(
  entries: T[],
  changed: { id: string }[],
) => {
  const ids = new Set(changed.map(({ id }) => id));
  return entries.filter(({ id }) => !ids.has(id));
};

type Entry = { id: string };
type List = {
  table: string;
  /** Its name in requests and answers. */
  field: string;
  schema: z.ZodType<Entry>;
  /** The time it is sorted by, newest first. */
  by: string;
  kept: number;
  deletable?: true;
};
/** Lists that are read as a whole and changed entry by entry. */
const LISTS: Record<string, List> = {
  // Follow-up questions of the assistant and the user's answers.
  '/api/assistant/questions': {
    ...{ table: 'assistant_questions', field: 'questions' },
    ...{ schema: assistantQuestionSchema, by: 'askedAt', kept: 500 },
    deletable: true,
  },
  // Which chats the user wants to read later.
  '/api/assistant/chat-marks': {
    ...{ table: 'chat_marks', field: 'marks' },
    ...{ schema: chatMarkSchema, by: 'changedAt', kept: 500 },
  },
  // Abilities the assistant is missing, with the user's decision.
  '/api/assistant/wishes': {
    ...{ table: 'assistant_wishes', field: 'wishes' },
    ...{ schema: wishSchema, by: 'askedAt', kept: GOAL.wishesKept },
  },
  // Emails the assistant proposed, with what became of them.
  '/api/assistant/mails': {
    ...{ table: 'assistant_mails', field: 'mails' },
    ...{ schema: assistantMailSchema, by: 'createdAt', kept: MAIL.kept },
  },
  // Applications that were found, with the user's decision.
  '/api/applications': {
    ...{ table: 'applications', field: 'applications' },
    ...{ schema: applicationSchema, by: 'foundAt', kept: APPLICATIONS.kept },
  },
  // What each device used of KIT's models, one entry a month.
  '/api/assistant/usage': {
    ...{ table: 'model_usage', field: 'usage' },
    ...{ schema: modelUsageSchema, by: 'updatedAt', kept: 60 },
  },
  // What the user says each model costs.
  '/api/assistant/prices': {
    ...{ table: 'model_prices', field: 'prices' },
    ...{ schema: modelPriceSchema, by: 'updatedAt', kept: 300 },
    deletable: true,
  },
  // Lets Privatemode reuse what it has read for this account.
  '/api/assistant/cache-salt': {
    ...{ table: 'cache_salts', field: 'salts' },
    ...{ schema: cacheSaltSchema, by: 'createdAt', kept: 1 },
  },
  // Experiments: what is compared, how, and what came of it.
  '/api/experiments': {
    ...{ table: 'experiments', field: 'experiments' },
    ...{ schema: experimentSchema, by: 'createdAt' },
    ...{ kept: EXPERIMENT.experiments, deletable: true },
  },
  '/api/experiments/tasks': {
    ...{ table: 'experiment_tasks', field: 'tasks' },
    ...{ schema: testTaskSchema, by: 'updatedAt' },
    ...{ kept: EXPERIMENT.tasks, deletable: true },
  },
  '/api/experiments/variants': {
    ...{ table: 'experiment_variants', field: 'variants' },
    ...{ schema: variantSchema, by: 'updatedAt' },
    ...{ kept: EXPERIMENT.variants, deletable: true },
  },
  '/api/experiments/runs': {
    ...{ table: 'experiment_runs', field: 'runs' },
    ...{ schema: experimentRunSchema, by: 'at' },
    ...{ kept: EXPERIMENT.runs, deletable: true },
  },
  '/api/experiments/ratings': {
    ...{ table: 'experiment_ratings', field: 'ratings' },
    ...{ schema: ratingSchema, by: 'at' },
    ...{ kept: EXPERIMENT.ratings, deletable: true },
  },
  '/api/experiments/states': stateList,
  // Which variant is in use, and where.
  '/api/assistant/context-choices': {
    ...{ table: 'context_choices', field: 'choices' },
    ...{ schema: contextChoiceSchema, by: 'changedAt' },
    ...{ kept: 200, deletable: true },
  },
  // What was prepared for them; kept apart, so the list keeps its format.
  '/api/applications/drafts': {
    ...{ table: 'application_drafts', field: 'drafts' },
    ...{ schema: applicationDraftSchema, by: 'preparedAt', kept: 50 },
  },
};

function listApi(
  database: PrivateContentDatabase,
  { table, field, schema, by, kept, deletable }: List,
  method: string,
  body: unknown,
) {
  const time = (entry: Entry) => String((entry as Entry & Row)[by]);
  const newest = (entries: Entry[]) =>
    entries.sort((a, b) => time(b).localeCompare(time(a)));
  const rows = tableOf(database, table, schema);
  if (method === 'GET') return { [field]: newest(rows.read()) };
  if (method === 'PUT') {
    const incoming = z.array(schema).min(1).max(50).parse(body);
    rows.write(
      newest([...incoming, ...without(rows.read(), incoming)]).slice(0, kept),
    );
    return { ok: true };
  }
  if (method === 'DELETE' && deletable) {
    const { id } = z.strictObject({ id: z.string().max(300) }).parse(body);
    rows.write(without(rows.read(), [{ id }]), id);
    return { ok: true };
  }
  return null;
}

/** Answers what belongs to the assistant; null for everything else. */
export function assistantContentApi(
  database: PrivateContentDatabase,
  route: string,
  method: string,
  body: unknown,
): Record<string, unknown> | null {
  const list = Object.hasOwn(LISTS, route) ? LISTS[route] : undefined;
  if (list) return listApi(database, list, method, body);
  // Results of projects' routines, newest first; see keptRuns.
  if (route === '/api/routines/runs') {
    // Long documents have a table of their own; see newerChat.
    const runs = tableOf(database, 'routine_runs', routineRunSchema);
    const long = tableOf(database, 'routine_runs_long', routineRunSchema);
    const valid = () => [...runs.read(), ...long.read()];
    if (method === 'GET')
      return {
        runs: valid().sort((a, b) => b.ranAt.localeCompare(a.ranAt)),
      };
    if (method === 'PUT') {
      const incoming = z.array(routineRunSchema).min(1).max(50).parse(body);
      const kept = keptRuns([...incoming, ...without(valid(), incoming)]);
      const isLong = ({ goal }: (typeof kept)[number]) =>
        Boolean(goal?.document && longDocument(goal.document));
      runs.write(kept.filter((run) => !isLong(run)));
      long.write(kept.filter(isLong));
      return { ok: true };
    }
  }
  // The text each watched page had at its last check, to find what is new.
  if (route === '/api/routines/pages') {
    const pages = tableOf(database, 'routine_pages', routinePageSchema);
    if (method === 'GET') return { pages: pages.read() };
    if (method === 'PUT') {
      const incoming = z.array(routinePageSchema).min(1).max(3).parse(body);
      // Pages of removed tasks are not kept forever.
      pages.write(
        [...without(pages.read(), incoming), ...incoming].slice(-200),
      );
      return { ok: true };
    }
  }
  // The keys this account's devices use to reach the AI services themselves.
  if (route === '/api/assistant/services') {
    const services = tableOf(database, 'assistant_services', aiServiceSchema);
    if (method === 'GET') {
      const saved = services.read();
      const earlier = database
        .peekRows('assistant_services')
        .flatMap((row) => earlierPrivatemode(row) ?? []);
      return {
        services: saved.some(({ id }) => id === 'own')
          ? saved
          : [...saved, ...earlier],
      };
    }
    if (method === 'PUT') {
      const service = aiServiceSchema.parse(body);
      services.write([...without(services.read(), [service]), service]);
      return { ok: true };
    }
    if (method === 'DELETE') {
      const { id } = z.strictObject({ id: z.enum(['kit', 'own']) }).parse(body);
      services.write(without(services.read(), [{ id }]), id);
      // Else it would take the place of the one just removed.
      if (id === 'own') services.write(services.read(), 'privatemode');
      return { ok: true };
    }
  }
  if (route === '/api/assistant/mailbox') {
    const rows = database.rows('assistant_mailbox');
    if (method === 'GET')
      return { mailbox: mailboxSchema.safeParse(rows[0]).data ?? null };
    if (method === 'PUT' || method === 'DELETE') {
      rows.splice(
        0,
        rows.length,
        ...(method === 'PUT' ? [mailboxSchema.parse(body)] : []),
      );
      return { ok: true };
    }
  }
  // The assistant's memory. Notes from before it was one are read along until
  // they are changed; their tables stay for the version that wrote them.
  if (route === '/api/memory') {
    const notes = tableOf(database, 'memory_notes', memoryNoteSchema);
    const earlier = [
      { place: 'global' as const, table: 'knowledge_notes' },
      { place: 'external' as const, table: 'external_knowledge' },
      { place: 'external' as const, table: 'external_memory' },
    ].map(({ place, table }) => ({
      place,
      rows: tableOf(database, table, earlierNoteSchema),
    }));
    if (method === 'GET') {
      const all = new Map(
        earlier.flatMap(({ place, rows }) =>
          rows
            .read()
            .map(({ id, title, text, links = [], sources = [], savedAt }) => [
              id,
              memoryNote({
                ...{ id, place, text, sources, savedAt },
                title: (title ?? text.replace(/\s+/g, ' ')).slice(0, 140),
                type: 'finding',
                links: links.map((link) => ({ ...link, relation: 'related' })),
              }),
            ]),
        ),
      );
      for (const note of notes.read()) all.set(note.id, note);
      return { notes: [...all.values()] };
    }
    if (method === 'PUT') {
      const incoming = z.array(memoryNoteSchema).min(1).max(50).parse(body);
      const all = [...without(notes.read(), incoming), ...incoming];
      if (all.length > MEMORY.notes) throw new Error('The memory is full.');
      notes.write(all);
      return { ok: true };
    }
    if (method === 'DELETE') {
      const { id } = z.strictObject({ id: z.string().max(60) }).parse(body);
      notes.write(
        without(notes.read(), [{ id }]).map((note) => ({
          ...note,
          links: note.links.filter(({ to }) => to !== id),
        })),
        id,
      );
      for (const { rows } of earlier)
        if (rows.read().some((row) => row.id === id))
          rows.write(
            without(rows.read(), [{ id }]).map((row) => ({
              ...row,
              ...(row.links && {
                links: row.links.filter(({ to }) => to !== id),
              }),
            })),
            id,
          );
      return { ok: true };
    }
  }
  // Recorded chats, also those older tabs cannot read; see newerChat.
  if (route === '/api/assistant/chats') {
    const older = tableOf(database, 'assistant_chats', assistantChatSchema);
    const newer = tableOf(
      database,
      'assistant_chats_newer',
      assistantChatSchema,
    );
    /** An older tab may have written to a chat that moved on. */
    const all = () => {
      const chats = new Map<string, AssistantChat>();
      for (const chat of [...older.read(), ...newer.read()]) {
        const known = chats.get(chat.id);
        chats.set(
          chat.id,
          known
            ? {
                ...chat,
                turns: mergeTurns(
                  known.turns,
                  chat.turns,
                  ASSISTANT_CHAT_TURNS,
                ),
              }
            : chat,
        );
      }
      return [...chats.values()].sort((a, b) =>
        b.updated_at.localeCompare(a.updated_at),
      );
    };
    if (method === 'GET') return { chats: all() };
    if (method === 'PUT') {
      const chat = assistantChatSchema.parse(body);
      const before = all().find(({ id }) => id === chat.id);
      if (before) {
        chat.turns = mergeTurns(before.turns, chat.turns, ASSISTANT_CHAT_TURNS);
        if (before.updated_at > chat.updated_at)
          chat.updated_at = before.updated_at;
      }
      const [to, from] = newerChat(chat) ? [newer, older] : [older, newer];
      to.write(keepChats([chat, ...without(to.read(), [chat])]));
      if (from.read().some(({ id }) => id === chat.id))
        from.write(keepChats(without(from.read(), [chat])));
      return { ok: true };
    }
    if (method === 'DELETE') {
      const { id } = oneId.parse(body);
      for (const table of [older, newer])
        table.write(keepChats(without(table.read(), [{ id }])), id);
      return { ok: true };
    }
  }
  // Questions being answered, to go on after the tab was closed.
  if (route === '/api/assistant/pending') {
    const pending = tableOf(database, 'pending_work', pendingWorkSchema);
    if (method === 'GET') return { pending: pending.read() };
    if (method === 'PUT') {
      const work = pendingWorkSchema.parse(body);
      pending.write([work, ...without(pending.read(), [work]).slice(0, 19)]);
      return { ok: true };
    }
    if (method === 'DELETE') {
      const { id } = oneId.parse(body);
      pending.write(without(pending.read(), [{ id }]), id);
      return { ok: true };
    }
  }
  // The external agent's settings, and what it had before it became a chat.
  if (route === '/api/external') {
    const chats = tableOf(database, 'external_chats', externalChatSchema);
    const memory = tableOf(database, 'external_memory', externalMemorySchema);
    const settings = tableOf(
      database,
      'external_settings',
      externalSettingsSchema,
    );
    if (method === 'GET')
      return {
        chats: keepExternalChats(chats.read()),
        memory: memory.read(),
        settings: settings.read()[0] ?? null,
      };
    if (method === 'PUT') {
      const change = externalChangeSchema.parse(body);
      if (change.chat || change.deleteChat) {
        const id = change.chat?.id ?? change.deleteChat;
        const before = chats.read().find((chat) => chat.id === change.chat?.id);
        if (change.chat && before)
          change.chat.turns = mergeTurns(
            before.turns,
            change.chat.turns,
            EXTERNAL.turns,
          );
        chats.write(
          keepExternalChats([
            ...(change.chat ? [change.chat] : []),
            ...chats.read().filter((chat) => chat.id !== id),
          ]),
          change.deleteChat,
        );
      }
      if (change.remember || change.forget)
        memory.write(
          [
            ...memory
              .read()
              .filter(
                ({ id }) =>
                  !change.forget?.includes(id) &&
                  !change.remember?.some((entry) => entry.id === id),
              ),
            ...(change.remember ?? []),
          ].slice(-EXTERNAL.memories),
        );
      if (change.settings) settings.write([change.settings]);
      return { ok: true };
    }
  }
  return null;
}
