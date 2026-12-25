import { z } from 'zod';

export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return (
      !Number.isNaN(d.getTime()) &&
      d.toISOString().slice(0, 10) === v &&
      Number(v.slice(0, 4)) >= 1900
    );
  }, 'Ungültiges Kalenderdatum');
const title = z.string().trim().min(1).max(300);
const id = z.string().uuid();
export const iliasUrlSchema = z
  .string()
  .url()
  .max(2000)
  .refine((v) => {
    let u: URL;
    try {
      u = new URL(v);
    } catch {
      return false;
    }
    return (
      u.origin === 'https://ilias.studium.kit.edu' &&
      !u.username &&
      !u.password &&
      ((/^\/(?:goto\.php\/[a-z]+\/\d+)?$/.test(u.pathname) && !u.search) ||
        (u.pathname === '/ilias.php' &&
          /^\?baseClass=ilrepositorygui&ref_id=\d+$/.test(u.search))) &&
      !u.hash
    );
  }, 'Nur bereinigte KIT-ILIAS-Links sind erlaubt');
export const categorySchema = z
  .object({
    id,
    name: title,
    weight: z.number().finite().min(0).max(10000),
    order: z.number().int().min(0),
  })
  .strict();
export const sourceSchema = z
  .object({
    id: z.string().min(1).max(200),
    url: iliasUrlSchema,
    title,
    category: title.nullable(),
    uploadedOn: dateSchema.nullable(),
    documentIds: z.array(z.string().min(1).max(200)).max(10000).optional(),
  })
  .strict();
export const itemSchema = z
  .object({
    id,
    title,
    categoryId: id,
    completion: z.number().finite().min(0).max(1),
    weightOverride: z.number().finite().min(0).max(10000).nullable(),
    relevant: z.boolean(),
    uploadedOn: dateSchema.nullable(),
    source: sourceSchema.nullable(),
    uploadUncertain: z.boolean().optional(),
    overrides: z
      .array(z.enum(['title', 'categoryId', 'relevant', 'uploadedOn']))
      .max(4),
  })
  .strict();
const materialPlanEntrySchema = z
  .object({
    total: z.number().int().min(0).max(10000).optional(),
    completed: z.number().finite().min(0).max(10000).optional(),
    weight: z.number().finite().min(0).max(10000).optional(),
  })
  .strict()
  .refine(
    (entry) =>
      entry.total === undefined ||
      entry.completed === undefined ||
      entry.completed <= entry.total,
    'Erledigte Anzahl darf die Gesamtanzahl nicht überschreiten.',
  );
export const materialPlanSchema = z
  .object({
    trackDeadline: dateSchema.nullable().optional(),
    lectures: materialPlanEntrySchema.optional(),
    exercises: materialPlanEntrySchema.optional(),
    worksheets: materialPlanEntrySchema.optional(),
    tutorials: materialPlanEntrySchema.optional(),
    tutorialSheets: materialPlanEntrySchema.optional(),
    other: materialPlanEntrySchema.optional(),
  })
  .strict();
export const courseSchema = z
  .object({
    id,
    name: title,
    description: z.string().max(3000),
    notes: z.string().max(3000).optional(),
    startDate: dateSchema,
    examDate: dateSchema.nullable(),
    bufferDays: z.number().int().min(0).max(730),
    followUpDays: z.number().int().min(0).max(730),
    mode: z.enum(['exam', 'track']),
    ects: z.number().finite().min(0).max(60).nullable().optional(),
    materialPlan: materialPlanSchema.optional(),
    categories: z.array(categorySchema).max(100),
    items: z.array(itemSchema).max(10000),
    sourceId: z.string().max(200).nullable(),
    sourceUrl: iliasUrlSchema.nullable(),
    lastSyncAt: z.string().datetime().nullable(),
  })
  .strict()
  .superRefine((c, ctx) => {
    for (const [key, values] of [
      ['categories', c.categories],
      ['items', c.items],
    ] as const) {
      if (new Set(values.map((v) => v.id)).size !== values.length)
        ctx.addIssue({ code: 'custom', message: 'Doppelte IDs', path: [key] });
    }
    const categories = new Set(c.categories.map((v) => v.id));
    if (c.items.some((i) => !categories.has(i.categoryId)))
      ctx.addIssue({
        code: 'custom',
        message: 'Unbekannte Kategorie',
        path: ['items'],
      });
    const sources = c.items.flatMap((i) => (i.source ? [i.source.id] : []));
    if (new Set(sources).size !== sources.length)
      ctx.addIssue({
        code: 'custom',
        message: 'Doppelte Quell-ID',
        path: ['items'],
      });
  });
export const ruleSchema = z
  .object({
    contains: z.string().trim().min(1).max(100),
    category: title.nullable(),
    relevant: z.boolean(),
  })
  .strict();
export const preferencesSchema = z
  .object({
    theme: z.enum(['light', 'dark', 'system']),
    locale: z.enum(['de', 'en']),
    rules: z.array(ruleSchema).max(100),
    fitnessProjectInitialized: z.literal(true).optional(),
  })
  .strict();
export const historySchema = z
  .object({
    id,
    at: z.string().datetime(),
    courseId: id,
    added: z.number().int().min(0),
    updated: z.number().int().min(0),
    warnings: z.array(z.string().max(1000)).max(500),
  })
  .strict();
export const projectWeightSchema = z.number().min(0.01).max(10000);
export const deliverableSchema = z
  .object({
    id,
    title,
    weight: projectWeightSchema,
    completedOn: dateSchema.nullable(),
    /** When this deliverable should be done; optional. */
    due: dateSchema.optional(),
  })
  .strict();
const projectDatesSchema = z
  .object({
    startDate: dateSchema,
    deadline: dateSchema.nullable(),
  })
  .strict()
  .refine(
    ({ startDate, deadline }) => deadline === null || deadline >= startDate,
    { path: ['deadline'], message: 'Deadline liegt vor dem Startdatum.' },
  );
export const projectLinkSchema = z
  .object({
    id,
    kind: z.enum(['project', 'process']),
    weight: projectWeightSchema,
  })
  .strict();
/** Limits of a project's routines. */
export const ROUTINE = {
  perProject: 10,
  urls: 3,
  note: 1_000,
  everyDays: 365,
} as const;
export const everyDaysSchema = z.number().int().min(1).max(ROUTINE.everyDays);
/** A public HTTPS page a routine reads. */
export const routineUrlSchema = z
  .string()
  .trim()
  .max(2_000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Only public https:// addresses.');
/**
 * Something a project does every day or every few days: a reminder, or
 * websites to read and compare with the last time ("note" says what to look for).
 */
export const routineSchema = z
  .object({
    id,
    title,
    urls: z.array(routineUrlSchema).max(ROUTINE.urls),
    note: z.string().trim().max(ROUTINE.note),
    active: z.boolean(),
    /** Days from one run to the next; left out for every day. */
    everyDays: everyDaysSchema.optional(),
    /** The assistant works on the project's goal, see goal-work.ts. */
    agent: z.literal(true).optional(),
  })
  .strict();
export const projectSchema = z
  .object({
    id,
    name: title,
    dates: projectDatesSchema,
    deliverables: z.array(deliverableSchema).max(10000),
    links: z.array(projectLinkSchema).max(1000).optional(),
    routines: z.array(routineSchema).max(ROUTINE.perProject).optional(),
  })
  .strict();
export const processAmountSchema = z.number().nonnegative().max(1_000_000);
export const processTargetSchema = processAmountSchema.min(0.01);
export const fitnessChannelSchema = z.enum(['core', 'shoulders', 'aerobic']);
const processFields = { id, name: title };
export const manualProcessSchema = z
  .object({
    ...processFields,
    kind: z.literal('manual'),
    unit: z.string().trim().min(1).max(40),
    startDate: dateSchema,
    initialTarget: processTargetSchema,
    targets: z.record(dateSchema, processTargetSchema),
    entries: z.record(dateSchema, processAmountSchema),
  })
  .strict();
export const processSchema = z
  .discriminatedUnion('kind', [
    manualProcessSchema,
    z
      .object({
        ...processFields,
        kind: z.literal('fitness'),
        channel: fitnessChannelSchema,
      })
      .strict(),
  ])
  .refine(
    (p) =>
      p.kind === 'fitness' ||
      (Object.keys(p.entries).every((date) => date >= p.startDate) &&
        Object.keys(p.targets).every((date) => date > p.startDate)),
    'Process entries and targets must fall within the tracking calendar.',
  );
export type ProjectLink = z.infer<typeof projectLinkSchema>;
export type FitnessChannel = z.infer<typeof fitnessChannelSchema>;
export type Process = z.infer<typeof processSchema>;
export type ManualProcess = z.infer<typeof manualProcessSchema>;
export type Project = z.infer<typeof projectSchema>;
export type Routine = z.infer<typeof routineSchema>;

export function validProjectLinks(projects: Project[], processes: Process[]) {
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const processIds = new Set(processes.map((p) => p.id));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  function visit(project: Project): boolean {
    if (visited.has(project.id)) return true;
    if (visiting.has(project.id)) return false;
    visiting.add(project.id);
    const targets = new Set<string>();
    for (const link of project.links ?? []) {
      if (targets.has(link.id)) return false;
      targets.add(link.id);
      if (link.kind === 'process') {
        if (!processIds.has(link.id)) return false;
      } else {
        const child = projectById.get(link.id);
        if (!child || !visit(child)) return false;
      }
    }
    visiting.delete(project.id);
    visited.add(project.id);
    return true;
  }
  return projects.every(visit);
}
export const workspaceSchema = z
  .object({
    version: z.literal(1),
    courses: z.array(courseSchema).max(500),
    projects: z.array(projectSchema).max(500).optional(),
    processes: z.array(processSchema).max(500).optional(),
    preferences: preferencesSchema,
    history: z.array(historySchema).max(100),
  })
  .strict()
  .superRefine((w, ctx) => {
    const ids = [
      ...w.courses.flatMap((c) => [
        c.id,
        ...c.categories.map((v) => v.id),
        ...c.items.map((v) => v.id),
      ]),
      ...(w.projects ?? []).flatMap((p) => [
        p.id,
        ...p.deliverables.map((v) => v.id),
      ]),
      ...(w.processes ?? []).map((p) => p.id),
    ];
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({
        code: 'custom',
        message: 'IDs müssen im Backup eindeutig sein',
      });
    if (!validProjectLinks(w.projects ?? [], w.processes ?? []))
      ctx.addIssue({
        code: 'custom',
        path: ['projects'],
        message:
          'Project links must point to existing items and cannot form cycles.',
      });
  });
export type Category = z.infer<typeof categorySchema>;
export type LearningItem = z.infer<typeof itemSchema>;
export type Course = z.infer<typeof courseSchema>;
export type Deliverable = z.infer<typeof deliverableSchema>;
export type Workspace = z.infer<typeof workspaceSchema>;
export type ClassificationRule = z.infer<typeof ruleSchema>;
export const emptyWorkspace = (): Workspace => ({
  version: 1,
  courses: [],
  preferences: { theme: 'system', locale: 'de', rules: [] },
  history: [],
});
export function createCourse(name: string, startDate: string): Course {
  return courseSchema.parse({
    id: crypto.randomUUID(),
    name,
    startDate,
    description: '',
    examDate: null,
    bufferDays: 7,
    followUpDays: 7,
    mode: 'exam',
    categories: [],
    items: [],
    sourceId: null,
    sourceUrl: null,
    lastSyncAt: null,
  });
}
