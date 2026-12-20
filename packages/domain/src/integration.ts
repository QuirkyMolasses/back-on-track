import { z } from 'zod';
import {
  discoveredDocumentKind,
  discoveryLabels,
  materialDiscoverySchema,
  type DiscoveryKind,
} from './material-discovery';
import { materialKind } from './material-summary';
import { isSolutionDocument, isExcludedSolutionItem } from './document-filters';
import {
  localClassificationSchema,
  validLocalClassification,
  localCategoryNames,
} from './local-classification';
import {
  materialFolderSchema,
  documentMaterialRole,
  materialChoice,
  MATERIAL_ROLES,
  type MaterialSources,
} from './material-sources';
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
    folderIds: z
      .array(z.string().regex(/^kit:(?:crs|fold|sess|grp|exc):\d+$/))
      .max(20)
      .optional(),
    format: z.string().max(30).nullable(),
    description: z.string().max(1000),
    uploadedOn: dateSchema.nullable(),
    modifiedOn: dateSchema.nullable(),
    detectedAt: z.string().datetime(),
    localClassification: localClassificationSchema.optional(),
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
            folders: z.array(materialFolderSchema).max(500).optional(),
            sourceDiscovery: materialDiscoverySchema.optional(),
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
  materialKind?: DiscoveryKind;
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
  materialSources?: MaterialSources;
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
export function exerciseTaskKey(
  doc: Pick<DocumentInput, 'title' | 'folderPath' | 'id'>,
) {
  const number =
    doc.title.match(
      /(?:[uü]bung(?:sblatt)?|uebung(?:sblatt)?|exercise|worksheet|sheet|blatt|aufgabe|l[oö]sung|loesung|solution|lsg)[\s_.-]*(\d{1,3})(?!\d)/i,
    )?.[1] ??
    doc.title.match(/(?:^|\D)(\d{1,3})(?!\d)/)?.[1] ??
    doc.folderPath.at(-1)?.match(/(?:^|\D)(\d{1,3})(?!\d)/)?.[1];
  if (number) return `exercise:${Number(number)}`;
  const stem = doc.title
    .toLocaleLowerCase('de')
    .replace(/\.[a-z0-9]{2,8}$/i, '')
    .replace(
      /musterl[oö]sung(?:en)?|musterloesung(?:en)?|l[oö]sung(?:en)?|loesung(?:en)?|solutions?|lsg|aufgaben?|[uü]bungsbl[aä]tter|[uü]bungsblatt|uebungsblatt|[uü]bung(?:en)?|uebung(?:en)?|exercise[s]?|worksheet[s]?/gi,
      '',
    )
    .replace(/[^\p{L}\p{N}]/gu, '');
  return stem.length >= 3
    ? `exercise:name:${stem.slice(0, 100)}`
    : `document:${doc.id}`;
}
export function classifyDocument(
  doc: DocumentInput,
  rules: SyncRule[],
  sources?: MaterialSources,
) {
  let classification = {
    category: 'Materialien',
    relevant: true,
    confidence: 0,
    needsReview: true,
    taskKey: `document:${doc.id}`,
  };
  let family = '';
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
    family = rule.family;
    classification = {
      category: rule.category,
      relevant: rule.relevant,
      confidence: direct ? 0.95 : 0.65,
      needsReview: !direct,
      taskKey:
        rule.groupBy === 'number' && number
          ? `${rule.family}:${Number(number)}`
          : `document:${doc.id}`,
    };
    break;
  }
  const role = sources ? documentMaterialRole(doc, sources) : null;
  if (role)
    classification = {
      ...classification,
      category: discoveryLabels[role],
      confidence: 1,
      needsReview: false,
      taskKey:
        role === 'exercises'
          ? exerciseTaskKey(doc)
          : materialUnitKey(doc, role),
    };
  else if (
    sources &&
    MATERIAL_ROLES.some(
      (role) => materialChoice(sources, role).status !== 'pending',
    )
  )
    classification.relevant = false;
  const automaticKinds = discoveredDocumentKind(doc, sources?.discovery);
  const refinedRole =
    role === 'exercises' &&
    automaticKinds.includes('worksheets') &&
    sources &&
    materialChoice(sources, 'worksheets').status === 'pending'
      ? 'worksheets'
      : role === 'tutorials' &&
          automaticKinds.includes('tutorialSheets') &&
          sources &&
          materialChoice(sources, 'tutorialSheets').status === 'pending'
        ? 'tutorialSheets'
        : null;
  const discovered = automaticKinds.filter(
    (kind) => !sources || materialChoice(sources, kind).status === 'pending',
  );
  const namedKind = materialKind(doc.title);
  const sourceKind =
    doc.objectType === 'sess'
      ? (discovered.find((kind) =>
          ['lectures', 'exercises', 'tutorials'].includes(kind),
        ) ?? null)
      : discovered.includes(namedKind!) ||
          (discovered.includes('exercises') && namedKind === 'worksheets') ||
          (discovered.includes('tutorials') && namedKind === 'tutorialSheets')
        ? namedKind
        : discovered.length === 1
          ? discovered[0]!
          : null;
  if (!role && sources?.discovery) {
    classification.relevant = discovered.length > 0;
    if (sourceKind)
      classification = {
        ...classification,
        category: discoveryLabels[sourceKind],
        needsReview: false,
        confidence: 1,
        taskKey: materialUnitKey(doc, sourceKind),
      };
  }
  if (
    !role &&
    sources &&
    namedKind &&
    materialChoice(sources, namedKind).status === 'none'
  )
    classification.relevant = false;
  if (
    isSolutionDocument(doc) ||
    (!sourceKind &&
      (!role || role === 'exercises') &&
      (role === 'exercises' || family === 'exercise'))
  )
    classification.taskKey = exerciseTaskKey(doc);
  const hint = validLocalClassification(doc);
  const compatibleHint =
    !role ||
    hint?.kind === role ||
    (role === 'exercises' &&
      (hint?.kind === 'worksheets' || hint?.kind === 'tutorialSheets')) ||
    (role === 'tutorials' && hint?.kind === 'tutorialSheets');
  if (
    hint &&
    hint.kind !== 'unknown' &&
    compatibleHint &&
    classification.relevant &&
    (classification.needsReview || role !== null)
  ) {
    // Local AI refines an uncertain label; saved exclusions and later explicit
    // document/task overrides still take precedence.
    classification.category = localCategoryNames[hint.kind];
    classification.confidence = 0.75;
    classification.needsReview = true;
    if (hint.kind === 'worksheets' || hint.kind === 'exercises')
      classification.taskKey = exerciseTaskKey(doc);
  }
  if (isSolutionDocument(doc)) {
    classification.relevant = false;
    classification.needsReview = false;
    classification.confidence = 1;
  }
  if (refinedRole) {
    classification.category = discoveryLabels[refinedRole];
    classification.taskKey = materialUnitKey(doc, refinedRole);
  }
  if (
    role &&
    sources &&
    automaticKinds.length === 1 &&
    materialChoice(sources, automaticKinds[0]!).status === 'none'
  )
    classification.relevant = false;
  const countedKind =
    refinedRole ??
    (role && !['lectures', 'exercises'].includes(role)
      ? role
      : !role
        ? sourceKind
        : null);
  return {
    ...classification,
    ...(countedKind ? { materialKind: countedKind } : {}),
  };
}
function materialUnitKey(
  doc: Pick<DocumentInput, 'title' | 'id' | 'objectType'>,
  kind: DiscoveryKind,
) {
  if (doc.objectType === 'sess') return `${kind}:session:${doc.id}`;
  const number = doc.title.match(/(?:^|\D)(\d{1,3})(?!\d)/)?.[1];
  const stem = doc.title
    .toLocaleLowerCase('de')
    .replace(/\.[a-z0-9]{2,8}$/i, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
  return `${kind}:${number ? Number(number) : stem || doc.id}`.slice(0, 145);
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
    const state = input.states.find((s) => s.sourceId === incoming.id);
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
    const exerciseGroups = new Map<string, (typeof course.items)[number]>();
    const solutionTaskTitles = new Map<string, string>();
    const ordered = [...incoming.documents].sort(
      (a, b) => Number(isSolutionDocument(a)) - Number(isSolutionDocument(b)),
    );
    if (
      /^(hilfe|info|inhalt|dashboard)$/i.test(course.name.trim()) &&
      !/^(hilfe|info|inhalt|dashboard)$/i.test(incoming.title.trim())
    )
      course.name = incoming.title;
    for (const observed of ordered) {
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
        folderIds: observed.folderIds ?? old?.folderIds,
        ...(input.batch.sourceKey.startsWith('feed:') && old
          ? { title: old.title, folderPath: old.folderPath }
          : {}),
      };
      const retainedHint =
        observed.localClassification ?? old?.localClassification;
      delete data.localClassification;
      if (
        retainedHint &&
        validLocalClassification({ ...data, localClassification: retainedHint })
      )
        data.localClassification = retainedHint;
      const classification = classifyDocument(
        data,
        input.rules,
        state.materialSources,
      );
      const solution = isSolutionDocument(data);
      const overrides = old?.overrides ?? {};
      const relevant =
          !solution && (overrides.relevant ?? classification.relevant),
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
      const oldTask = task;
      if (solution) {
        if (oldTask?.source?.id.startsWith('kit:'))
          solutionTaskTitles.set(oldTask.id, data.title);
        task = undefined;
      }
      if (
        !solution &&
        !overrides.taskKey &&
        (taskKey.startsWith('exercise:') || classification.materialKind)
      )
        task = exerciseGroups.get(taskKey) ?? task;
      if (
        task &&
        oldTask &&
        oldTask.id !== task.id &&
        !oldTask.overrides.includes('relevant')
      ) {
        task.completion = Math.max(task.completion, oldTask.completion);
        task.weightOverride ??= oldTask.weightOverride;
        oldTask.relevant = false;
      }
      if (relevant && !task && !solution) {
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
      if (task) {
        if (
          !overrides.taskKey &&
          (taskKey.startsWith('exercise:') || classification.materialKind)
        )
          exerciseGroups.set(taskKey, task);
        if (!solution && !task.overrides.includes('title'))
          task.title = data.title;
        const currentCategory = course.categories.find(
          (c) => c.id === task.categoryId,
        );
        if (
          !solution &&
          !task.overrides.includes('categoryId') &&
          (!task.source?.category ||
            currentCategory?.name === task.source.category)
        ) {
          let targetCategory = course.categories.find(
            (c) =>
              c.name.toLocaleLowerCase('de') ===
              category.toLocaleLowerCase('de'),
          );
          if (!targetCategory) {
            targetCategory = {
              id: crypto.randomUUID(),
              name: category,
              weight: currentCategory?.weight ?? 1,
              order: course.categories.length,
            };
            course.categories.push(targetCategory);
          }
          task.categoryId = targetCategory.id;
        }
        if (task.source)
          task.source = {
            ...task.source,
            title: solution ? task.source.title : data.title,
            category: solution ? task.source.category : category,
            url: solution ? task.source.url : data.url,
          };
      }
      const stored: StoredDocument = {
        ...data,
        ...(classification.materialKind
          ? { materialKind: classification.materialKind }
          : {}),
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
        lastSeenAt:
          (input.batch.sourceKey === 'reclassify' ||
            input.batch.sourceKey === 'local-ai') &&
          old
            ? old.lastSeenAt
            : input.batch.checkedAt,
        missing:
          input.batch.sourceKey === 'reclassify'
            ? (old?.missing ?? false)
            : false,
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
        ...(state.materialSources?.discovery
          ? (() => {
              const current = classifyDocument(
                old,
                input.rules,
                state.materialSources,
              );
              if (
                MATERIAL_ROLES.every(
                  (role) =>
                    materialChoice(state.materialSources!, role).status ===
                    'pending',
                ) &&
                !discoveredDocumentKind(old, state.materialSources?.discovery)
                  .length &&
                Object.values(state.materialSources!.discovery!.sources).some(
                  (source) =>
                    source.status === 'unknown' ||
                    (source.status === 'found' && !source.counted),
                )
              )
                return {};
              return {
                relevant: old.overrides.relevant ?? current.relevant,
                materialKind: current.materialKind,
              };
            })()
          : {}),
        ...(isSolutionDocument(old)
          ? { relevant: false, taskId: null, needsReview: false }
          : {}),
        missing:
          incoming.complete && incoming.inventoryComplete !== false
            ? true
            : old.missing,
      });
    // Grouped documents contribute once. Date metadata remains independent of discovery time.
    const all = [...documents.filter((d) => d.courseSourceId === incoming.id)];
    for (const task of course.items) {
      const attached = all.filter((d) => d.taskId === task.id);
      if (
        !attached.some((d) => !isSolutionDocument(d)) &&
        (solutionTaskTitles.has(task.id) || isExcludedSolutionItem(task))
      ) {
        task.relevant = false;
        if (task.source && solutionTaskTitles.has(task.id))
          task.source = {
            ...task.source,
            title: solutionTaskTitles.get(task.id)!,
            category: 'Lösungen',
          };
        continue;
      }
      if (!attached.length) {
        if (
          task.source?.id.startsWith('kit:task:') &&
          !task.overrides.includes('relevant')
        )
          task.relevant = false;
        continue;
      }
      if (!task.overrides.includes('relevant'))
        task.relevant = attached.some(
          (d) => d.relevant && !isSolutionDocument(d),
        );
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
  event: Pick<NewDocumentEvent, 'id' | 'title' | 'url' | 'category'> & {
    documentSourceId?: string | null;
  },
  previews: boolean,
) {
  return {
    version: 1,
    eventId: event.id,
    title: previews ? `Back on Track: ${event.category}` : 'Back on Track',
    body: previews ? event.title : 'Eine neue ILIAS-Datei ist verfügbar.',
    url: event.url,
    ...(event.documentSourceId?.startsWith('web:')
      ? { documentSourceId: event.documentSourceId }
      : {}),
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
