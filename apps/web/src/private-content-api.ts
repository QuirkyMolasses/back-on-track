import { pendingWorkSchema } from '../../../packages/domain/src/pending-work';
import {
  newerChat,
  type AssistantChat,
} from '../../../packages/domain/src/assistant-chats';
import { longDocument } from '../../../packages/domain/src/agent-document';
import {
  KNOWLEDGE,
  knowledgeNoteSchema,
} from '../../../packages/domain/src/knowledge';
import { GOAL, wishSchema } from '../../../packages/domain/src/goal-work';
import {
  keptRuns,
  routinePageSchema,
  routineRunSchema,
} from '../../../packages/domain/src/project-routines';
import { z } from 'zod';
import {
  integrationSettingsSchema,
  materialSourcesSchema,
  syncBatchSchema,
  fileCheckRequestSchema,
  localClassificationRequestSchema,
  storedDocumentSchema,
  materialSourceId,
} from '../../../packages/domain/src/index';
import { workspaceSnapshot, changeWorkspace } from '../../worker/src/workspace';
import { readFitness, changeFitness } from '../../worker/src/fitness';
import { habitsSnapshot, changeHabits } from '../../worker/src/habits';
import {
  pomodoroSnapshot,
  savePomodoro,
  saveIntervals,
} from '../../worker/src/pomodoro';
import { statisticsPage } from '../../worker/src/statistics';
import {
  settingsFor,
  applyBatch,
  reclassifyDocuments,
} from '../../worker/src/sync';
import {
  applyFileCheck,
  fileCheckDetails,
  fileCheckStatuses,
} from '../../worker/src/file-checks';
import { ApiError } from '../../worker/src/env';
import {
  ASSISTANT_CHAT_TURNS,
  assistantChatSchema,
  keepChats,
  mergeTurns,
} from '../../../packages/domain/src/assistant-chats';
import {
  MAIL,
  assistantMailSchema,
  mailboxSchema,
  type AssistantMail,
} from '../../../packages/domain/src/mail';
import {
  APPLICATIONS,
  applicationDraftSchema,
  applicationSchema,
} from '../../../packages/domain/src/applications';
import {
  EXTERNAL,
  externalChangeSchema,
  externalChatSchema,
  externalMemorySchema,
  externalSettingsSchema,
  keepExternalChats,
} from '../../../packages/domain/src/external-agent';
import { assistantQuestionSchema } from '../../../packages/domain/src/agent-plans';
import { PrivateContentDatabase } from './private-content-db';

export async function privateContentApi(
  database: PrivateContentDatabase,
  path: string,
  method: string,
  body?: unknown,
) {
  const db = database.asAdmin(),
    owner = database.owner,
    url = new URL(path, 'https://local.invalid'),
    route = url.pathname;
  if (route === '/_private/metadata') {
    const data = z
      .object({
        connections: z.array(z.record(z.string(), z.unknown())),
        devices: z.array(z.record(z.string(), z.unknown())),
        pushConfigured: z.boolean().optional(),
        alias: z
          .object({
            path: z.string(),
            label: z.string(),
            id: z.string().optional(),
            extensionId: z.string().optional(),
          })
          .nullable()
          .optional(),
      })
      .parse(body);
    if (data.pushConfigured !== undefined)
      database.one('_infrastructure').pushConfigured = data.pushConfigured;
    for (const [table, rows] of [
      ['extension_connections', data.connections],
      ['push_subscriptions', data.devices],
    ] as const) {
      const old = database.rows(table);
      database.replace(
        table,
        rows.map((r) => ({
          ...old.find((v) => v.id === r.id),
          ...r,
          user_id: owner,
          label: old.find((v) => v.id === r.id)?.label ?? r.label,
        })),
      );
    }
    if (data.alias) {
      const alias = data.alias,
        table =
          alias.path === '/api/devices'
            ? 'push_subscriptions'
            : 'extension_connections';
      const row = database
        .rows(table)
        .find((r) =>
          alias.id
            ? r.id === alias.id
            : r.extension_id === alias.extensionId && !r.revoked,
        );
      if (row) row.label = alias.label;
    }
    return { ok: true };
  }
  if (route === '/_private/inbox') {
    const item = z
      .object({
        id: z.string().uuid(),
        operation: z.unknown(),
        envelope: z.unknown().optional(),
      })
      .parse(body);
    if (database.rows('_inbox_receipts').some((r) => r.id === item.id))
      return { ok: true };
    try {
      const operation = z
        .object({
          path: z.string(),
          method: z.string(),
          body: z.unknown().optional(),
        })
        .strict()
        .parse(item.operation);
      if (
        ![
          '/api/integration/discovery',
          '/api/integration/sync',
          '/api/integration/report',
          '/api/integration/file-checks',
          '/api/integration/local-classification',
        ].includes(operation.path) ||
        operation.method !== 'POST'
      )
        throw new Error('Unsupported encrypted import');
      const candidate = PrivateContentDatabase.from(owner, database.state);
      await privateContentApi(
        candidate,
        operation.path,
        operation.method,
        operation.body,
      );
      database.adopt(candidate);
    } catch (e) {
      database.put('_rejected_imports', {
        id: item.id,
        operation: item.operation,
        envelope: item.envelope,
        error: e instanceof Error ? e.message : 'Encrypted import rejected',
      });
    }
    database.put('_inbox_receipts', { id: item.id });
    return { ok: true };
  }
  if (route === '/api/workspace' && method === 'GET')
    return {
      ...(await workspaceSnapshot(db, owner)),
      integration: await integrationStatus(database),
    };
  if (route === '/api/workspace/changes' && method === 'POST')
    return {
      ...(await changeWorkspace(db, owner, body)),
      integration: await integrationStatus(database),
    };
  if (route === '/api/fitness') {
    if (method === 'GET')
      return readFitness(
        db,
        owner,
        url.searchParams.get('timeZone') ?? 'Europe/Berlin',
      );
    if (method === 'POST') return changeFitness(db, owner, body);
  }
  if (route === '/api/habits')
    return method === 'GET'
      ? habitsSnapshot(db, owner)
      : changeHabits(db, owner, body);
  if (route === '/api/pomodoro')
    return method === 'GET'
      ? pomodoroSnapshot(db, owner)
      : savePomodoro(db, owner, body);
  if (route === '/api/pomodoro/intervals' && method === 'POST')
    return saveIntervals(db, owner, body);
  if (route === '/api/pomodoro/alert' && method === 'POST') {
    const r = z
      .object({ deviceId: z.string().uuid(), phaseId: z.string().uuid() })
      .strict()
      .parse(body);
    return {
      claimed: database.call('claim_pomodoro_alert', {
        owner_id: owner,
        device_id: r.deviceId,
        phase_id: r.phaseId,
      }),
    };
  }
  if (route === '/api/statistics' && method === 'GET')
    return statisticsPage(db, owner, url.searchParams.get('before'));
  if (route === '/api/documents' && method === 'GET')
    return database.snapshot().documents;
  if (route === '/api/documents' && method === 'PATCH') {
    const r = z
      .object({
        courseSourceId: z.string(),
        sourceId: z.string(),
        overrides: storedDocumentSchema.shape.overrides,
      })
      .strict()
      .parse(body);
    const course = database
      .rows('ilias_courses')
      .find((c) => c.source_id === r.courseSourceId);
    if (!course) throw new ApiError(404, 'Course not found');
    return applyBatch(
      db,
      owner,
      {
        version: 2,
        sourceKey: 'reclassify',
        checkedAt: new Date().toISOString(),
        courses: [
          {
            id: r.courseSourceId,
            title: String(course.title),
            url: String(course.url),
            complete: false,
            warnings: [],
            documents: [],
          },
        ],
      },
      r,
    );
  }
  if (route === '/api/integration' && method === 'GET')
    return integrationStatus(database);
  if (route === '/api/integration/settings' && method === 'PUT') {
    const settings = integrationSettingsSchema.parse(body);
    await settingsFor(db, owner);
    Object.assign(database.one('ilias_integrations'), settings);
    await reclassifyDocuments(db, owner);
    return { ok: true };
  }
  if (route === '/api/integration/material-sources' && method === 'PUT') {
    const r = z
      .object({
        sourceId: z.string().regex(/^kit:crs:\d+$/),
        materialSources: materialSourcesSchema,
      })
      .strict()
      .parse(body);
    for (const role of [
      'lectures',
      'exercises',
      'worksheets',
      'tutorials',
      'tutorialSheets',
    ] as const) {
      const choice = r.materialSources[role];
      const id = choice?.url && materialSourceId(choice.url);
      if (id?.startsWith('kit:crs:') && id !== r.sourceId)
        throw new ApiError(
          400,
          'Bitte einen Materialordner dieses Kurses wählen.',
        );
    }
    const { lectures, exercises } = r.materialSources;
    if (lectures.url && lectures.url === exercises.url)
      throw new ApiError(
        400,
        'Bitte unterschiedliche Ordner für Vorlesungen und Übungen wählen.',
      );
    await reclassifyDocuments(db, owner, r);
    return { ok: true };
  }
  if (route === '/api/integration/courses' && method === 'PUT') {
    const r = z
      .object({
        sourceId: z.string(),
        selected: z.boolean(),
        notify: z.boolean(),
        courseId: z.string().uuid().nullable(),
      })
      .strict()
      .parse(body);
    if (
      r.courseId &&
      !database
        .rows('courses')
        .some((c) => c.id === r.courseId && !c.archived_at)
    )
      throw new ApiError(403, 'Unknown course');
    const row = database
      .rows('ilias_courses')
      .find((c) => c.source_id === r.sourceId);
    if (!row) throw new ApiError(404, 'Course not found');
    Object.assign(row, {
      selected: r.selected,
      notify: r.notify,
      course_id: r.courseId,
    });
    return { ok: true };
  }
  if (route === '/api/integration/discovery' && method === 'POST') {
    await settingsFor(db, owner);
    const r = z
      .object({
        accountId: z.string().optional(),
        coverage: z.string(),
        scope: z.literal('favorites'),
        complete: z.boolean(),
        sourceFound: z.boolean().optional(),
        emptyConfirmed: z.boolean().optional(),
        courses: z.array(
          z.object({ id: z.string(), title: z.string(), url: z.string() }),
        ),
      })
      .strict()
      .parse(body);
    if (r.accountId && r.accountId !== owner)
      throw new ApiError(403, 'Wrong account');
    const confirmed =
      (r.sourceFound ?? r.courses.length > 0) &&
      (r.courses.length > 0 || r.emptyConfirmed === true);
    if (!confirmed)
      throw new ApiError(
        400,
        'Favourites could not be confirmed; existing courses are retained.',
      );
    return {
      ok: true,
      revision: database.call('reconcile_favourites', {
        owner_id: owner,
        inventory: r.courses,
        complete: r.complete,
        confirmed,
      }),
    };
  }
  if (route === '/api/integration/sync' && method === 'POST') {
    const { requestId, accountId, ...payload } = z
      .object({
        requestId: z.string().uuid().optional(),
        accountId: z.string().uuid().optional(),
      })
      .passthrough()
      .parse(body);
    if (accountId && accountId !== owner)
      throw new ApiError(403, 'Wrong account');
    return applyBatch(
      db,
      owner,
      syncBatchSchema.parse(payload),
      undefined,
      requestId,
    );
  }
  if (route === '/api/integration/local-classification' && method === 'POST') {
    const r = localClassificationRequestSchema.parse(body);
    if (r.accountId !== owner) throw new ApiError(403, 'Wrong account');
    const result = await applyBatch(
      db,
      owner,
      {
        version: 2,
        sourceKey: 'local-ai',
        checkedAt: new Date().toISOString(),
        courses: [],
      },
      undefined,
      r.requestId,
      undefined,
      r.items,
    );
    return { revision: result.revision, applied: result.localAiApplied ?? [] };
  }
  if (route === '/api/integration/report' && method === 'POST') {
    const r = z
      .object({ error: z.string().max(2000) })
      .strict()
      .parse(body);
    await settingsFor(db, owner);
    Object.assign(database.one('ilias_integrations'), {
      last_checked_at: new Date().toISOString(),
      last_error: r.error,
    });
    return { ok: true };
  }
  if (route === '/api/integration/file-checks' && method === 'GET')
    return { courses: await fileCheckStatuses(db, owner) };
  if (route === '/api/integration/file-checks' && method === 'POST')
    return applyFileCheck(db, owner, fileCheckRequestSchema.parse(body));
  if (route === '/api/integration/file-checks/details' && method === 'GET')
    return fileCheckDetails(
      db,
      owner,
      url.searchParams.get('courseSourceId') ?? '',
    );
  // Results of projects' routines, newest first; see keptRuns.
  if (route === '/api/routines/runs') {
    // Long documents have a table of their own; see newerChat.
    const runs = database.rows('routine_runs');
    const long = database.rows('routine_runs_long');
    const valid = () =>
      [...runs, ...long].flatMap((row) => {
        const run = routineRunSchema.safeParse(row);
        return run.success ? [run.data] : [];
      });
    if (method === 'GET')
      return {
        runs: valid().sort((a, b) => b.ranAt.localeCompare(a.ranAt)),
      };
    if (method === 'PUT') {
      const incoming = z.array(routineRunSchema).min(1).max(50).parse(body);
      const ids = new Set(incoming.map(({ id }) => id));
      const kept = keptRuns([
        ...incoming,
        ...valid().filter(({ id }) => !ids.has(id)),
      ]);
      const isLong = ({ goal }: (typeof kept)[number]) =>
        Boolean(goal?.document && longDocument(goal.document));
      runs.splice(0, runs.length, ...kept.filter((run) => !isLong(run)));
      long.splice(0, long.length, ...kept.filter(isLong));
      return { ok: true };
    }
  }
  // Abilities the assistant is missing, with the user's decision.
  if (route === '/api/assistant/wishes') {
    const wishes = database.rows('assistant_wishes');
    const valid = () =>
      wishes.flatMap((row) => {
        const wish = wishSchema.safeParse(row);
        return wish.success ? [wish.data] : [];
      });
    if (method === 'GET')
      return {
        wishes: valid().sort((a, b) => b.askedAt.localeCompare(a.askedAt)),
      };
    if (method === 'PUT') {
      const incoming = z.array(wishSchema).min(1).max(50).parse(body);
      const ids = new Set(incoming.map(({ id }) => id));
      const kept = [...incoming, ...valid().filter(({ id }) => !ids.has(id))]
        .sort((a, b) => b.askedAt.localeCompare(a.askedAt))
        .slice(0, GOAL.wishesKept);
      wishes.splice(0, wishes.length, ...kept);
      return { ok: true };
    }
  }
  // Emails the assistant proposed, with what became of them.
  if (route === '/api/assistant/mails') {
    const mails = database.rows('assistant_mails');
    const valid = () =>
      mails.flatMap((row) => {
        const mail = assistantMailSchema.safeParse(row);
        return mail.success ? [mail.data] : [];
      });
    const newest = (a: AssistantMail, b: AssistantMail) =>
      b.createdAt.localeCompare(a.createdAt);
    if (method === 'GET') return { mails: valid().sort(newest) };
    if (method === 'PUT') {
      const incoming = z.array(assistantMailSchema).min(1).max(50).parse(body);
      const ids = new Set(incoming.map(({ id }) => id));
      const kept = [...incoming, ...valid().filter(({ id }) => !ids.has(id))]
        .sort(newest)
        .slice(0, MAIL.kept);
      mails.splice(0, mails.length, ...kept);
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
  // What was prepared for them; kept apart, so the list keeps its format.
  if (route === '/api/applications/drafts') {
    const read = () =>
      database.peekRows('application_drafts').flatMap((row) => {
        const draft = applicationDraftSchema.safeParse(row);
        return draft.success ? [draft.data] : [];
      });
    if (method === 'GET') return { drafts: read() };
    if (method === 'PUT') {
      const incoming = z
        .array(applicationDraftSchema)
        .min(1)
        .max(50)
        .parse(body);
      const ids = new Set(incoming.map(({ id }) => id));
      database.replace(
        'application_drafts',
        [...incoming, ...read().filter(({ id }) => !ids.has(id))]
          .sort((a, b) => b.preparedAt.localeCompare(a.preparedAt))
          .slice(0, 50),
      );
      return { ok: true };
    }
  }
  // Applications the daily checks found, with the user's decision.
  if (route === '/api/applications') {
    const applications = database.rows('applications');
    const valid = () =>
      applications.flatMap((row) => {
        const application = applicationSchema.safeParse(row);
        return application.success ? [application.data] : [];
      });
    if (method === 'GET')
      return {
        applications: valid().sort((a, b) =>
          b.foundAt.localeCompare(a.foundAt),
        ),
      };
    if (method === 'PUT') {
      const incoming = z.array(applicationSchema).min(1).max(50).parse(body);
      const ids = new Set(incoming.map(({ id }) => id));
      const kept = [...incoming, ...valid().filter(({ id }) => !ids.has(id))]
        .sort((a, b) => b.foundAt.localeCompare(a.foundAt))
        .slice(0, APPLICATIONS.kept);
      applications.splice(0, applications.length, ...kept);
      return { ok: true };
    }
  }
  // The text each watched page had at its last check, to find what is new.
  if (route === '/api/routines/pages') {
    const pages = database.rows('routine_pages');
    if (method === 'GET')
      return {
        pages: pages.flatMap((row) => {
          const page = routinePageSchema.safeParse(row);
          return page.success ? [page.data] : [];
        }),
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
  // Follow-up questions of the assistant and the user's answers; only in
  // the encrypted vault, newest first, at most 500.
  if (route === '/api/assistant/questions') {
    const questions = database.rows('assistant_questions');
    const valid = () =>
      questions.flatMap((row) => {
        const question = assistantQuestionSchema.safeParse(row);
        return question.success ? [question.data] : [];
      });
    if (method === 'GET')
      return {
        questions: valid().sort((a, b) => b.askedAt.localeCompare(a.askedAt)),
      };
    if (method === 'PUT') {
      const incoming = z
        .array(assistantQuestionSchema)
        .min(1)
        .max(50)
        .parse(body);
      const ids = new Set(incoming.map(({ id }) => id));
      const kept = [...incoming, ...valid().filter(({ id }) => !ids.has(id))]
        .sort((a, b) => b.askedAt.localeCompare(a.askedAt))
        .slice(0, 500);
      questions.splice(0, questions.length, ...kept);
      return { ok: true };
    }
    if (method === 'DELETE') {
      const { id } = z.object({ id: z.string().uuid() }).strict().parse(body);
      const index = questions.findIndex((row) => row.id === id);
      if (index >= 0) questions.splice(index, 1);
      return { ok: true };
    }
  }
  // The assistant's linked notes.
  if (route === '/api/knowledge' || route === '/api/knowledge/external') {
    const table =
      route === '/api/knowledge' ? 'knowledge_notes' : 'external_knowledge';
    const stored = () =>
      database.peekRows(table).flatMap((row) => {
        const note = knowledgeNoteSchema.safeParse(row);
        return note.success ? [note.data] : [];
      });
    if (method === 'GET') return { notes: stored() };
    if (method === 'PUT') {
      const incoming = z.array(knowledgeNoteSchema).min(1).max(50).parse(body);
      const ids = new Set(incoming.map(({ id }) => id));
      database.replace(
        table,
        [...stored().filter(({ id }) => !ids.has(id)), ...incoming].slice(
          -KNOWLEDGE.notes,
        ),
      );
      return { ok: true };
    }
    if (method === 'DELETE') {
      const { id } = z.strictObject({ id: z.uuid() }).parse(body);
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
  // Recorded assistant chats exist only inside the encrypted vault.
  if (route === '/api/assistant/chats') {
    const tables = ['assistant_chats', 'assistant_chats_newer'] as const;
    const [older, newer] = tables.map((table) => {
      const read = () =>
        database.peekRows(table).flatMap((row) => {
          const chat = assistantChatSchema.safeParse(row);
          return chat.success ? [chat.data] : [];
        });
      return {
        read,
        write: (chats: AssistantChat[]) =>
          database.replace(table, keepChats(chats)),
      };
    }) as [
      { read: () => AssistantChat[]; write: (chats: AssistantChat[]) => void },
      { read: () => AssistantChat[]; write: (chats: AssistantChat[]) => void },
    ];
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
      const { id } = z.object({ id: z.string().uuid() }).strict().parse(body);
      for (const table of [older, newer])
        if (table.read().some((chat) => chat.id === id))
          table.write(table.read().filter((chat) => chat.id !== id));
      return { ok: true };
    }
  }
  // Questions being answered, to go on after the tab was closed.
  if (route === '/api/assistant/pending') {
    const pending = () =>
      database.peekRows('pending_work').flatMap((row) => {
        const work = pendingWorkSchema.safeParse(row);
        return work.success ? [work.data] : [];
      });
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
      const { id } = z.strictObject({ id: z.uuid() }).parse(body);
      database.replace(
        'pending_work',
        pending().filter((work) => work.id !== id),
      );
      return { ok: true };
    }
  }
  // The external agent's own storage: nothing else of the account is read
  // here, and no other route reads it.
  if (route === '/api/external') {
    const read = <T>(table: string, schema: z.ZodType<T>) =>
      database.rows(table).flatMap((row) => {
        const parsed = schema.safeParse(row);
        return parsed.success ? [parsed.data] : [];
      });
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
  if (route === '/api/notifications/read' && method === 'POST') {
    const r = z.object({ id: z.string().uuid() }).strict().parse(body);
    const row = database.rows('notification_events').find((e) => e.id === r.id);
    if (row) row.read_at = new Date().toISOString();
    return { ok: true };
  }
  throw new ApiError(
    400,
    'This action is not a private content operation: ' + route,
  );
}
export async function integrationStatus(database: PrivateContentDatabase) {
  const { row, settings } = await settingsFor(
    database.asAdmin(),
    database.owner,
  );
  const metadata = (table: string, columns: string[]) =>
    database
      .rows(table)
      .map((r) => Object.fromEntries(columns.map((k) => [k, r[k] ?? null])));
  return {
    settings,
    courses: database.rows('ilias_courses'),
    fileChecks: await fileCheckStatuses(database.asAdmin(), database.owner),
    last_checked_at: row.last_checked_at,
    last_success_at: row.last_success_at,
    last_error: row.last_error,
    discovery_coverage: row.discovery_coverage,
    devices: metadata('push_subscriptions', [
      'id',
      'label',
      'active',
      'created_at',
    ]),
    events: metadata('notification_events', [
      'id',
      'title',
      'category',
      'url',
      'course_id',
      'created_at',
      'read_at',
    ]),
    connections: metadata('extension_connections', [
      'id',
      'label',
      'extension_id',
      'expires_at',
      'last_used_at',
      'revoked',
    ]),
    feeds: metadata('ilias_feed_sources', [
      'id',
      'course_source_id',
      'enabled',
      'last_success_at',
      'last_checked_at',
      'last_error',
    ]),
    deliveries: [],
    pushConfigured:
      database.rows('_infrastructure')[0]?.pushConfigured === true,
    feedConfigured: false,
  };
}
