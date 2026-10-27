import { z } from 'zod';
import {
  dateSchema,
  iliasUrlSchema,
  workspaceSchema,
  createCourse,
  type Workspace,
} from './model';

export const syncRuleSchema = z
  .object({
    contains: z.string().trim().min(1).max(100),
    category: z.string().trim().min(1).max(100),
    relevant: z.boolean(),
    family: z.string().trim().min(1).max(50),
    groupBy: z.enum(['number', 'document']),
    field: z.enum(['title', 'path', 'description', 'all']).default('all'),
  })
  .strict();
export type SyncRule = z.infer<typeof syncRuleSchema>;
export const DEFAULT_SYNC_RULES: SyncRule[] = [
  {
    contains: 'organisator',
    category: 'Organisation',
    relevant: false,
    family: 'admin',
    groupBy: 'document',
    field: 'all',
  },
  {
    contains: 'musterlösung',
    category: 'Musterlösungen',
    relevant: true,
    family: 'exercise',
    groupBy: 'number',
    field: 'all',
  },
  {
    contains: 'loesung',
    category: 'Musterlösungen',
    relevant: true,
    family: 'exercise',
    groupBy: 'number',
    field: 'all',
  },
  {
    contains: 'lösung',
    category: 'Musterlösungen',
    relevant: true,
    family: 'exercise',
    groupBy: 'number',
    field: 'all',
  },
  {
    contains: 'tutorium',
    category: 'Tutoriumsblätter',
    relevant: true,
    family: 'tutorial',
    groupBy: 'number',
    field: 'all',
  },
  {
    contains: 'tut_',
    category: 'Tutoriumsblätter',
    relevant: true,
    family: 'tutorial',
    groupBy: 'number',
    field: 'all',
  },
  {
    contains: 'übung',
    category: 'Übungsblätter',
    relevant: true,
    family: 'exercise',
    groupBy: 'number',
    field: 'all',
  },
  {
    contains: 'uebung',
    category: 'Übungsblätter',
    relevant: true,
    family: 'exercise',
    groupBy: 'number',
    field: 'all',
  },
  {
    contains: 'exercise',
    category: 'Übungsblätter',
    relevant: true,
    family: 'exercise',
    groupBy: 'number',
    field: 'all',
  },
  {
    contains: 'aufzeichnung',
    category: 'Vorlesungsaufzeichnungen',
    relevant: true,
    family: 'lecture',
    groupBy: 'number',
    field: 'all',
  },
  {
    contains: 'vorlesung',
    category: 'Vorlesungsfolien',
    relevant: true,
    family: 'lecture',
    groupBy: 'number',
    field: 'all',
  },
  {
    contains: 'lecture',
    category: 'Vorlesungsfolien',
    relevant: true,
    family: 'lecture',
    groupBy: 'number',
    field: 'all',
  },
  {
    contains: 'vl_',
    category: 'Vorlesungsfolien',
    relevant: true,
    family: 'lecture',
    groupBy: 'number',
    field: 'all',
  },
];
export const documentInputSchema = z
  .object({
    id: z.string().min(1).max(200),
    title: z.string().trim().min(1).max(300),
    url: iliasUrlSchema,
    objectType: z.string().max(20),
    objectId: z.string().max(100).nullable(),
    documentId: z.string().max(100).nullable(),
    folderPath: z.array(z.string().max(300)).max(20),
    format: z.string().max(30).nullable(),
    description: z.string().max(1000),
    uploadedOn: dateSchema.nullable(),
    modifiedOn: dateSchema.nullable(),
    detectedAt: z.string().datetime(),
  })
  .strict();
export type DocumentInput = z.infer<typeof documentInputSchema>;
export const syncBatchSchema = z
  .object({
    version: z.literal(2),
    sourceKey: z.string().min(1).max(100).default('browser'),
    checkedAt: z.string().datetime(),
    courses: z
      .array(
        z
          .object({
            id: z.string().regex(/^kit:crs:\d+$/),
            title: z.string().trim().min(1).max(300),
            url: iliasUrlSchema,
            complete: z.boolean(),
            inventoryComplete: z.boolean().optional(),
            documents: z.array(documentInputSchema).max(10000),
            warnings: z.array(z.string().max(1000)).max(100),
          })
          .strict(),
      )
      .max(100),
  })
  .strict()
  .refine(
    (v) => new Set(v.courses.map((c) => c.id)).size === v.courses.length,
    'Duplicate courses',
  );
export type SyncBatch = z.infer<typeof syncBatchSchema>;
export interface StoredDocument extends DocumentInput {
  courseSourceId: string;
  courseId: string;
  taskId: string | null;
  category: string;
  relevant: boolean;
  confidence: number;
  needsReview: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  missing: boolean;
  overrides: {
    relevant?: boolean;
    category?: string;
    uploadedOn?: string | null;
    taskKey?: string;
  };
}
export interface SyncCourseState {
  sourceId: string;
  selected: boolean;
  courseId: string | null;
  baseline: boolean;
}
export interface NewDocumentEvent {
  id: string;
  key: string;
  courseId: string;
  courseSourceId: string;
  documentSourceId: string;
  title: string;
  category: string;
  url: string;
  createdAt: string;
}
export const notificationPreferencesSchema = z
  .object({
    enabled: z.boolean(),
    desktop: z.boolean(),
    push: z.boolean(),
    previews: z.boolean(),
    categories: z.array(z.string().max(100)).max(100),
  })
  .strict();
export type NotificationPreferences = z.infer<
  typeof notificationPreferencesSchema
>;
export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  enabled: false,
  desktop: false,
  push: false,
  previews: false,
  categories: [],
};
export function classifyDocument(doc: DocumentInput, rules: SyncRule[]) {
  for (const rule of rules) {
    const text =
      rule.field === 'title'
        ? doc.title
        : rule.field === 'path'
          ? doc.folderPath.join(' / ')
          : rule.field === 'description'
            ? doc.description
            : [
                doc.title,
                ...doc.folderPath,
                doc.description,
                doc.objectType,
              ].join(' ');
    if (
      !text
        .toLocaleLowerCase('de')
        .includes(rule.contains.toLocaleLowerCase('de'))
    )
      continue;
    const direct = doc.title
      .toLocaleLowerCase('de')
      .includes(rule.contains.toLocaleLowerCase('de'));
    const number =
      doc.title.match(/(?:^|\D)(\d{1,3})(?!\d)/)?.[1] ??
      doc.folderPath.at(-1)?.match(/(?:^|\D)(\d{1,3})(?!\d)/)?.[1];
    return {
      category: rule.category,
      relevant: rule.relevant,
      confidence: direct ? 0.95 : 0.65,
      needsReview: !direct,
      taskKey:
        rule.groupBy === 'number' && number
          ? `${rule.family}:${Number(number)}`
          : `document:${doc.id}`,
    };
  }
  return {
    category: 'Ungeprüft',
    relevant: false,
    confidence: 0,
    needsReview: true,
    taskKey: `document:${doc.id}`,
  };
}
export function notificationAllowed(
  p: NotificationPreferences,
  category: string,
  courseEnabled = true,
) {
  return (
    p.enabled &&
    courseEnabled &&
    (!p.categories.length || p.categories.includes(category))
  );
}

/** Deterministic merge: source records and weighted learning tasks have separate identities. */
export function synchronizeDocuments(input: {
  workspace: Workspace;
  batch: SyncBatch;
  existing: StoredDocument[];
  states: SyncCourseState[];
  rules: SyncRule[];
}) {
  const workspace = structuredClone(input.workspace);
  const documents: StoredDocument[] = [];
  const events: NewDocumentEvent[] = [];
  for (const incoming of input.batch.courses) {
    const state = input.states.find(
      (s) => s.sourceId === incoming.id && s.selected,
    );
    if (!state) continue;
    let course = workspace.courses.find(
      (c) => c.id === state.courseId || c.sourceId === incoming.id,
    );
    if (!course) {
      course = createCourse(incoming.title, input.batch.checkedAt.slice(0, 10));
      workspace.courses.push(course);
    }
    course.sourceId = incoming.id;
    course.sourceUrl = incoming.url;
    if (incoming.complete) course.lastSyncAt = input.batch.checkedAt;
    const previous = input.existing.filter(
      (d) => d.courseSourceId === incoming.id,
    );
    const seen = new Set<string>();
    for (const observed of incoming.documents) {
      if (seen.has(observed.id)) continue;
      seen.add(observed.id);
      const old = previous.find((d) => d.id === observed.id);
      const data: DocumentInput = {
        ...observed,
        objectId: observed.objectId ?? old?.objectId ?? null,
        documentId: observed.documentId ?? old?.documentId ?? null,
        modifiedOn: observed.modifiedOn ?? old?.modifiedOn ?? null,
        description: observed.description || old?.description || '',
        format: observed.format ?? old?.format ?? null,
        ...(input.batch.sourceKey.startsWith('feed:') && old
          ? { title: old.title, folderPath: old.folderPath }
          : {}),
      };
      const classification = classifyDocument(data, input.rules);
      const overrides = old?.overrides ?? {};
      const relevant = overrides.relevant ?? classification.relevant,
        category = overrides.category ?? classification.category;
      const uploadedOn = Object.hasOwn(overrides, 'uploadedOn')
        ? (overrides.uploadedOn ?? null)
        : (data.uploadedOn ?? old?.uploadedOn ?? null);
      const taskKey = overrides.taskKey ?? classification.taskKey;
      let task = overrides.taskKey?.startsWith('task:')
        ? course.items.find((i) => i.id === overrides.taskKey!.slice(5))
        : course.items.find(
            (i) =>
              (!overrides.taskKey && i.id === old?.taskId) ||
              i.source?.id === data.id ||
              i.source?.id === `kit:task:${incoming.id}:${taskKey}`,
          );
      if (relevant && !task) {
        let cat = course.categories.find(
          (c) =>
            c.name.toLocaleLowerCase('de') === category.toLocaleLowerCase('de'),
        );
        if (!cat) {
          cat = {
            id: crypto.randomUUID(),
            name: category,
            weight: 1,
            order: course.categories.length,
          };
          course.categories.push(cat);
        }
        task = {
          id: crypto.randomUUID(),
          title: data.title,
          categoryId: cat.id,
          completion: 0,
          weightOverride: null,
          relevant: true,
          uploadedOn,
          source: {
            id: `kit:task:${incoming.id}:${taskKey}`,
            title: data.title,
            url: data.url,
            category,
            uploadedOn,
          },
          overrides: [],
        };
        course.items.push(task);
      }
      const stored: StoredDocument = {
        ...data,
        uploadedOn,
        courseSourceId: incoming.id,
        courseId: course.id,
        taskId: task?.id ?? null,
        category,
        relevant,
        confidence:
          overrides.category !== undefined || overrides.relevant !== undefined
            ? 1
            : classification.confidence,
        needsReview:
          overrides.category !== undefined || overrides.relevant !== undefined
            ? false
            : classification.needsReview,
        firstSeenAt: old?.firstSeenAt ?? input.batch.checkedAt,
        lastSeenAt: input.batch.checkedAt,
        missing: false,
        overrides,
      };
      documents.push(stored);
      if (
        !old &&
        state.baseline &&
        relevant &&
        !course.items.some((i) => i.source?.id === data.id)
      )
        events.push({
          id: crypto.randomUUID(),
          key: `${incoming.id}/${data.id}`,
          courseId: course.id,
          courseSourceId: incoming.id,
          documentSourceId: data.id,
          title: data.title,
          category,
          url: data.url,
          createdAt: input.batch.checkedAt,
        });
    }
    for (const old of previous.filter((d) => !seen.has(d.id)))
      documents.push({
        ...old,
        missing:
          incoming.complete && incoming.inventoryComplete !== false
            ? true
            : old.missing,
      });
    // Grouped documents contribute once. Date metadata remains independent of discovery time.
    const all = [...documents.filter((d) => d.courseSourceId === incoming.id)];
    for (const task of course.items) {
      const attached = all.filter((d) => d.taskId === task.id);
      if (!attached.length) {
        if (
          task.source?.id.startsWith('kit:task:') &&
          !task.overrides.includes('relevant')
        )
          task.relevant = false;
        continue;
      }
      if (!task.overrides.includes('relevant'))
        task.relevant = attached.some((d) => d.relevant);
      const dates = attached
        .filter((d) => d.relevant && d.uploadedOn)
        .map((d) => d.uploadedOn!)
        .sort();
      if (!task.overrides.includes('uploadedOn'))
        task.uploadedOn = dates.at(-1) ?? null;
      if (
        attached.some((d) => d.relevant && !d.uploadedOn) &&
        !task.overrides.includes('uploadedOn')
      )
        task.uploadUncertain = true;
      else delete task.uploadUncertain;
      if (task.source)
        task.source = {
          ...task.source,
          documentIds: attached.map((d) => d.id),
          uploadedOn: task.uploadedOn,
        };
    }
  }
  return { workspace: workspaceSchema.parse(workspace), documents, events };
}
export function pushMessage(
  event: Pick<NewDocumentEvent, 'id' | 'title' | 'url' | 'category'>,
  previews: boolean,
) {
  return {
    version: 1,
    eventId: event.id,
    title: previews ? `Back on Track: ${event.category}` : 'Back on Track',
    body: previews
      ? event.title
      : 'Neues relevantes Lernmaterial ist verfügbar.',
    url: event.url,
    tag: `bot:${event.id}`,
  };
}
export function retryAt(attempt: number, now: number, retryAfterSeconds = 0) {
  return (
    now +
    Math.max(
      Math.min(3600, 30 * 2 ** Math.min(attempt, 7)),
      Math.min(86400, retryAfterSeconds),
    ) *
      1000
  );
}
export function isPushEndpoint(value: string) {
  try {
    const u = new URL(value);
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      ([
        'fcm.googleapis.com',
        'updates.push.services.mozilla.com',
        'web.push.apple.com',
      ].includes(u.hostname) ||
        u.hostname.endsWith('.push.apple.com') ||
        u.hostname.endsWith('.notify.windows.com'))
    );
  } catch {
    return false;
  }
}
export function safeDiagnostic(value: unknown) {
  const text = value instanceof Error ? value.message : String(value);
  return text
    .replace(/https?:\/\/[^\s<>"']+/gi, '[URL entfernt]')
    .replace(/(?:bot_sync_|sb_secret_)[A-Za-z0-9_-]+/g, '[Token entfernt]')
    .replace(
      /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
      '[Token entfernt]',
    )
    .slice(0, 1000);
}
export const pushSubscriptionSchema = z
  .object({
    endpoint: z
      .string()
      .url()
      .max(2000)
      .refine(isPushEndpoint, 'Unsupported push service'),
    keys: z
      .object({
        p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
        auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
      })
      .strict(),
    expirationTime: z.number().nullable().optional(),
  })
  .strict();
