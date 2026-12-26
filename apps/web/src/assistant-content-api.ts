// What the assistant stores in the encrypted vault: chats, notes, questions,
// emails, applications and the results of routines.
import { z } from 'zod';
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
  KNOWLEDGE,
  knowledgeNoteSchema,
} from '../../../packages/domain/src/knowledge';
import {
  assistantMailSchema,
  MAIL,
  mailboxSchema,
} from '../../../packages/domain/src/mail';
import { pendingWorkSchema } from '../../../packages/domain/src/pending-work';
import {
  keptRuns,
  routinePageSchema,
  routineRunSchema,
} from '../../../packages/domain/src/project-routines';
import type { PrivateContentDatabase } from './private-content-db';

type Row = Record<string, unknown>;
const oneId = z.strictObject({ id: z.uuid() });

/** The rows this version understands. */
const readable = <T>(rows: readonly Readonly<Row>[], schema: z.ZodType<T>) =>
  rows.flatMap((row) => {
    const parsed = schema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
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
  const stored = () => readable(database.peekRows(table), schema);
  if (method === 'GET') return { [field]: newest(stored()) };
  if (method === 'PUT') {
    const incoming = z.array(schema).min(1).max(50).parse(body);
    database.replace(
      table,
      newest([...incoming, ...without(stored(), incoming)]).slice(0, kept),
    );
    return { ok: true };
  }
  if (method === 'DELETE' && deletable) {
    const { id } = oneId.parse(body);
    database.replace(
      table,
      database.peekRows(table).filter((row) => row.id !== id) as Row[],
    );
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
    const runs = database.rows('routine_runs');
    const long = database.rows('routine_runs_long');
    const valid = () => readable([...runs, ...long], routineRunSchema);
    if (method === 'GET')
      return {
        runs: valid().sort((a, b) => b.ranAt.localeCompare(a.ranAt)),
      };
    if (method === 'PUT') {
      const incoming = z.array(routineRunSchema).min(1).max(50).parse(body);
      const kept = keptRuns([...incoming, ...without(valid(), incoming)]);
      const isLong = ({ goal }: (typeof kept)[number]) =>
        Boolean(goal?.document && longDocument(goal.document));
      runs.splice(0, runs.length, ...kept.filter((run) => !isLong(run)));
      long.splice(0, long.length, ...kept.filter(isLong));
      return { ok: true };
    }
  }
  // The text each watched page had at its last check, to find what is new.
  if (route === '/api/routines/pages') {
    const pages = database.rows('routine_pages');
    if (method === 'GET')
      return {
        pages: readable(pages, routinePageSchema),
      };
    if (method === 'PUT') {
      const incoming = z.array(routinePageSchema).min(1).max(3).parse(body);
      for (const page of incoming) {
        const index = pages.findIndex((row) => row.id === page.id);
        if (index >= 0) pages.splice(index, 1, page);
        else pages.push(page);
      }
      // Pages of removed tasks are not kept forever.
      if (pages.length > 200) pages.splice(0, pages.length - 200);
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
  // The assistant's linked notes.
  if (route === '/api/knowledge' || route === '/api/knowledge/external') {
    const table =
      route === '/api/knowledge' ? 'knowledge_notes' : 'external_knowledge';
    const stored = () =>
      readable(database.peekRows(table), knowledgeNoteSchema);
    if (method === 'GET') return { notes: stored() };
    if (method === 'PUT') {
      const incoming = z.array(knowledgeNoteSchema).min(1).max(50).parse(body);
      database.replace(
        table,
        [...without(stored(), incoming), ...incoming].slice(-KNOWLEDGE.notes),
      );
      return { ok: true };
    }
    if (method === 'DELETE') {
      const { id } = oneId.parse(body);
      database.replace(
        table,
        stored()
          .filter((note) => note.id !== id)
          .map((note) => ({
            ...note,
            links: note.links.filter(({ to }) => to !== id),
          })),
      );
      return { ok: true };
    }
  }
  // Recorded chats, also those older tabs cannot read; see newerChat.
  if (route === '/api/assistant/chats') {
    const stored = (table: string) => ({
      read: () => readable(database.peekRows(table), assistantChatSchema),
      write: (chats: AssistantChat[]) =>
        database.replace(table, keepChats(chats)),
    });
    const older = stored('assistant_chats');
    const newer = stored('assistant_chats_newer');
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
      const others = (chats: AssistantChat[]) =>
        chats.filter(({ id }) => id !== chat.id);
      to.write([chat, ...others(to.read())]);
      if (from.read().some(({ id }) => id === chat.id))
        from.write(others(from.read()));
      return { ok: true };
    }
    if (method === 'DELETE') {
      const { id } = oneId.parse(body);
      for (const table of [older, newer])
        if (table.read().some((chat) => chat.id === id))
          table.write(table.read().filter((chat) => chat.id !== id));
      return { ok: true };
    }
  }
  // Questions being answered, to go on after the tab was closed.
  if (route === '/api/assistant/pending') {
    const pending = () =>
      readable(database.peekRows('pending_work'), pendingWorkSchema);
    if (method === 'GET') return { pending: pending() };
    if (method === 'PUT') {
      const work = pendingWorkSchema.parse(body);
      database.replace('pending_work', [
        work,
        ...pending()
          .filter(({ id }) => id !== work.id)
          .slice(0, 19),
      ]);
      return { ok: true };
    }
    if (method === 'DELETE') {
      const { id } = oneId.parse(body);
      database.replace(
        'pending_work',
        pending().filter((work) => work.id !== id),
      );
      return { ok: true };
    }
  }
  // The external agent's settings, and what it had before it became a chat.
  if (route === '/api/external') {
    const read = <T>(table: string, schema: z.ZodType<T>) =>
      readable(database.peekRows(table), schema);
    const chats = () => read('external_chats', externalChatSchema);
    const memory = () => read('external_memory', externalMemorySchema);
    if (method === 'GET')
      return {
        chats: keepExternalChats(chats()),
        memory: memory(),
        settings: read('external_settings', externalSettingsSchema)[0] ?? null,
      };
    if (method === 'PUT') {
      const change = externalChangeSchema.parse(body);
      if (change.chat || change.deleteChat) {
        const id = change.chat?.id ?? change.deleteChat;
        const before = chats().find((chat) => chat.id === change.chat?.id);
        if (change.chat && before)
          change.chat.turns = mergeTurns(
            before.turns,
            change.chat.turns,
            EXTERNAL.turns,
          );
        database.replace(
          'external_chats',
          keepExternalChats([
            ...(change.chat ? [change.chat] : []),
            ...chats().filter((chat) => chat.id !== id),
          ]),
        );
      }
      if (change.remember || change.forget)
        database.replace(
          'external_memory',
          [
            ...memory().filter(
              ({ id }) =>
                !change.forget?.includes(id) &&
                !change.remember?.some((entry) => entry.id === id),
            ),
            ...(change.remember ?? []),
          ].slice(-EXTERNAL.memories),
        );
      if (change.settings)
        database.replace('external_settings', [change.settings]);
      return { ok: true };
    }
  }
  return null;
}
