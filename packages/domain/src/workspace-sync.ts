import { z } from 'zod';
import {
  dateSchema,
  projectLinkSchema,
  validProjectLinks,
  workspaceSchema,
  type Workspace,
} from './model';
import {
  fitnessProjectId,
  removeProjectLinks,
  setupFitnessProject,
} from './projects';

export const workspaceChangeSchema = z
  .object({
    id: z.string().uuid(),
    path: z.array(z.string().max(300)).min(1).max(8),
    before: z.unknown(),
    after: z.unknown(),
    remove: z.boolean().default(false),
  })
  .strict();
export type WorkspaceChange = z.infer<typeof workspaceChangeSchema>;
export const workspaceConflictSchema = z.object({
  id: z.string().uuid(),
  path: z.array(z.string()),
  before: z.unknown(),
  local: z.unknown(),
  remote: z.unknown(),
  remove: z.boolean(),
});
export type WorkspaceConflict = z.infer<typeof workspaceConflictSchema>;
export const changesRequestSchema = z
  .object({
    requestId: z.string().uuid(),
    baseRevision: z.number().int().nonnegative(),
    changes: z.array(workspaceChangeSchema).max(2000),
    resolutions: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            choice: z.enum(['local', 'remote']),
          })
          .strict(),
      )
      .max(100)
      .default([]),
  })
  .strict();

type RecordValue = Record<string, unknown>;
const record = (v: unknown): v is RecordValue =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const ordered = (_key: string, value: unknown) =>
  record(value)
    ? Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, value[key]]),
      )
    : value;
const equal = (a: unknown, b: unknown, project = false) => {
  const replacer = project ? ordered : undefined;
  return (
    JSON.stringify(a ?? null, replacer) === JSON.stringify(b ?? null, replacer)
  );
};
const entities = (v: unknown): v is RecordValue[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((x: unknown) => record(x) && typeof x.id === 'string');
export const isProjectLinkChange = (path: string[]) =>
  path[0] === 'projects' && path[2] === 'links';

export function workspaceChanges(
  before: Workspace,
  after: Workspace,
): WorkspaceChange[] {
  const changes: WorkspaceChange[] = [];
  const fitnessProject = after.projects?.find((p) => p.id === fitnessProjectId);
  if (
    fitnessProject &&
    after.preferences.fitnessProjectInitialized &&
    !before.preferences.fitnessProjectInitialized
  ) {
    const startedOn = fitnessProject.dates.startDate;
    before = setupFitnessProject(before, startedOn);
    changes.push({
      id: crypto.randomUUID(),
      path: ['fitnessProjectSetup'],
      before: null,
      after: startedOn,
      remove: false,
    });
  }
  function walk(a: unknown, b: unknown, path: string[]) {
    if (equal(a, b)) return;
    const projectEntity = path[0] === 'projects' && path.length === 2;
    if (
      projectEntity &&
      a === undefined &&
      record(b) &&
      Array.isArray(b.links)
    ) {
      const { links, ...project } = b;
      walk(a, project, path);
      walk([], links, [...path, 'links']);
      return;
    }
    if (Array.isArray(a) && Array.isArray(b) && (entities(a) || entities(b))) {
      const left = new Map(a.map((v: RecordValue) => [String(v.id), v]));
      const right = new Map(b.map((v: RecordValue) => [String(v.id), v]));
      for (const id of new Set([...left.keys(), ...right.keys()]))
        walk(left.get(id), right.get(id), [...path, id]);
    } else if (
      record(a) &&
      record(b) &&
      !(path[0] === 'projects' && path.length === 3 && path[2] === 'dates')
    ) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (projectEntity && key === 'links')
          walk(a.links ?? [], b.links ?? [], [...path, key]);
        else walk(a[key], b[key], [...path, key]);
      }
    } else
      changes.push({
        id: crypto.randomUUID(),
        path,
        before: a ?? null,
        after: b ?? null,
        remove: b === undefined,
      });
  }
  walk(
    {
      ...before,
      projects: before.projects ?? [],
      processes: before.processes ?? [],
    },
    {
      ...after,
      projects: after.projects ?? [],
      processes: after.processes ?? [],
    },
    [],
  );
  return [
    ...changes.filter(
      (c) =>
        c.path[0] !== 'version' &&
        c.path[0] !== 'history' &&
        !isProjectLinkChange(c.path),
    ),
    ...changes.filter((c) => isProjectLinkChange(c.path)),
  ];
}

function location(
  root: unknown,
  path: string[],
  create = false,
): { parent: RecordValue | unknown[]; key: string | number } | null {
  let current: unknown = root;
  for (let i = 0; i < path.length - 1; i++) {
    if (Array.isArray(current))
      current = current.find((v: unknown) => record(v) && v.id === path[i]);
    else if (record(current)) {
      if (current[path[i]!] === undefined && create) current[path[i]!] = {};
      current = current[path[i]!];
    } else return null;
  }
  const last = path.at(-1)!;
  if (Array.isArray(current))
    return {
      parent: current,
      key: current.findIndex((v: unknown) => record(v) && v.id === last),
    };
  return record(current) ? { parent: current, key: last } : null;
}
export function changeValue(workspace: Workspace, path: string[]) {
  const at = location(workspace, path);
  if (!at) return null;
  return (at.parent as RecordValue)[at.key] ?? null;
}
function assign(workspace: Workspace, change: WorkspaceChange) {
  const at = location(workspace, change.path);
  if (!at) return false;
  if (Array.isArray(at.parent)) {
    const index = Number(at.key);
    if (change.remove) {
      if (index >= 0) at.parent.splice(index, 1);
    } else if (index < 0) at.parent.push(structuredClone(change.after));
    else at.parent[index] = structuredClone(change.after);
  } else if (change.remove) delete at.parent[String(at.key)];
  else at.parent[String(at.key)] = structuredClone(change.after);
  return true;
}
export function editableChange(change: WorkspaceChange) {
  const p = change.path;
  if (p[0] === 'fitnessProjectSetup')
    return (
      p.length === 1 &&
      !change.remove &&
      dateSchema.safeParse(change.after).success
    );
  if (p[0] === 'preferences')
    return (
      p.length === 2 &&
      (['theme', 'locale', 'rules'].includes(p[1]!) ||
        (p[1] === 'fitnessProjectInitialized' &&
          !change.remove &&
          change.after === true))
    );
  if (p[0] === 'processes')
    return (
      p.length === 2 ||
      (p.length === 3 && ['name', 'unit', 'initialTarget'].includes(p[2]!)) ||
      (p.length === 4 &&
        ['entries', 'targets'].includes(p[2]!) &&
        dateSchema.safeParse(p[3]).success)
    );
  if (p[0] === 'projects')
    return (
      p.length === 2 ||
      (p.length === 3 && ['name', 'dates'].includes(p[2]!)) ||
      (p[2] === 'links' &&
        (p.length === 4 || (p.length === 5 && p[4] === 'weight'))) ||
      (p[2] === 'deliverables' &&
        (p.length === 4 ||
          (p.length === 5 &&
            ['title', 'weight', 'completedOn', 'due'].includes(p[4]!)))) ||
      // The whole list when the first routine comes or the last one goes.
      (p[2] === 'routines' &&
        (p.length === 3 ||
          p.length === 4 ||
          (p.length === 5 &&
            ['title', 'urls', 'note', 'active', 'everyDays', 'agent'].includes(
              p[4]!,
            ))))
    );
  if (p[0] !== 'courses' || p.length < 2) return false;
  if (p.length === 2) return true;
  if (p.length === 3)
    return [
      'name',
      'description',
      'notes',
      'startDate',
      'examDate',
      'bufferDays',
      'followUpDays',
      'mode',
      'ects',
      'materialPlan',
    ].includes(p[2]!);
  if (p[2] === 'categories')
    return (
      p.length === 4 ||
      (p.length === 5 && ['name', 'weight', 'order'].includes(p[4]!))
    );
  if (p[2] === 'materialPlan')
    return (
      (p.length === 4 && p[3] === 'trackDeadline') ||
      (p.length >= 4 &&
        p.length <= 5 &&
        [
          'lectures',
          'exercises',
          'worksheets',
          'tutorials',
          'tutorialSheets',
          'other',
        ].includes(p[3]!) &&
        (p.length === 4 || ['total', 'completed', 'weight'].includes(p[4]!)))
    );
  return (
    p[2] === 'items' &&
    (p.length === 4 ||
      (p.length === 5 &&
        [
          'title',
          'categoryId',
          'completion',
          'weightOverride',
          'relevant',
          'uploadedOn',
          'overrides',
        ].includes(p[4]!)))
  );
}
export function applyWorkspaceChanges(
  workspace: Workspace,
  changes: WorkspaceChange[],
  force = false,
) {
  let next = structuredClone(workspace);
  const conflicts: WorkspaceConflict[] = [];
  const applied: string[] = [];
  const removed: WorkspaceChange[] = [];
  function conflict(change: WorkspaceChange, current: unknown) {
    conflicts.push({
      id: change.id,
      path: change.path,
      before: change.before,
      local: change.after,
      remote: current,
      remove: change.remove,
    });
  }
  function apply(change: WorkspaceChange) {
    if (!editableChange(change))
      throw new Error('Diese Quelldaten können nicht direkt geändert werden.');
    const [entity, id] = change.path;
    if (entity === 'fitnessProjectSetup') {
      next = setupFitnessProject(next, dateSchema.parse(change.after));
      applied.push(change.id);
      return;
    }
    const project = entity === 'projects';
    const process = entity === 'processes';
    if (project) next.projects ??= [];
    if (process) next.processes ??= [];
    const current = changeValue(next, change.path);
    if (
      !force &&
      !equal(current, change.before, project || process) &&
      !equal(current, change.after, project || process)
    ) {
      conflict(change, current);
      return;
    }
    const parent = isProjectLinkChange(change.path)
      ? next.projects?.find((p) => p.id === id)
      : undefined;
    if (parent) {
      const prior = parent.links;
      parent.links = structuredClone(prior ?? []);
      const assigned = assign(next, change);
      const newLink = change.path.length === 4 && !change.remove;
      const parsed = newLink ? projectLinkSchema.safeParse(change.after) : null;
      if (
        !assigned ||
        (parsed && (!parsed.success || parsed.data.id !== change.path[3])) ||
        !parent.links.every(
          (value) => projectLinkSchema.safeParse(value).success,
        ) ||
        !validProjectLinks(next.projects!, next.processes ?? [])
      ) {
        if (prior === undefined) delete parent.links;
        else parent.links = prior;
        conflict(change, current);
        return;
      }
    } else if (!assign(next, change)) {
      conflict(change, current);
      return;
    }
    if ((project || process) && change.path.length === 2 && change.remove)
      removed.push(change);
    applied.push(change.id);
  }

  // Endpoints may be created in the same request as their links.
  for (const change of changes)
    if (!isProjectLinkChange(change.path)) apply(change);
  for (const { path } of removed) {
    const items = path[0] === 'projects' ? next.projects : next.processes;
    if (next.projects && !items?.some((item) => item.id === path[1]))
      next.projects = removeProjectLinks(
        next.projects,
        path[0] === 'projects' ? 'project' : 'process',
        path[1]!,
      );
  }
  for (const change of changes)
    if (isProjectLinkChange(change.path)) apply(change);
  return { workspace: workspaceSchema.parse(next), conflicts, applied };
}

// Old browser snapshots have no acknowledged base. Merge additions and editable
// values by stable IDs; absence in this legacy snapshot never means deletion.
export function recoverLegacyWorkspace(
  local: Workspace,
  remote: Workspace,
): Workspace {
  const next = structuredClone(remote);
  next.preferences = structuredClone(local.preferences);
  if (remote.preferences.fitnessProjectInitialized)
    next.preferences.fitnessProjectInitialized = true;
  for (const process of local.processes ?? []) {
    const processes = (next.processes ??= []);
    const index = processes.findIndex((p) => p.id === process.id);
    const target = processes[index];
    if (!target) processes.push(structuredClone(process));
    else if (target.kind === 'manual' && process.kind === 'manual') {
      processes[index] = {
        ...structuredClone(process),
        entries: { ...target.entries, ...process.entries },
        targets: { ...target.targets, ...process.targets },
      };
    } else processes[index] = structuredClone(process);
  }
  for (const project of local.projects ?? []) {
    const projects = (next.projects ??= []);
    const target = projects.find((p) => p.id === project.id);
    if (!target) {
      projects.push(structuredClone(project));
      continue;
    }
    target.name = project.name;
    target.dates = structuredClone(project.dates);
    for (const link of project.links ?? []) {
      const links = (target.links ??= []);
      const existing = links.find((candidate) => candidate.id === link.id);
      if (existing) Object.assign(existing, link);
      else links.push(structuredClone(link));
    }
    for (const deliverable of project.deliverables) {
      const current = target.deliverables.find((d) => d.id === deliverable.id);
      if (current) Object.assign(current, deliverable);
      else target.deliverables.push(structuredClone(deliverable));
    }
  }
  for (const old of local.courses) {
    const target = next.courses.find(
      (c) => c.id === old.id || (old.sourceId && c.sourceId === old.sourceId),
    );
    if (!target) {
      next.courses.push(structuredClone(old));
      continue;
    }
    for (const key of [
      'name',
      'description',
      'startDate',
      'examDate',
      'bufferDays',
      'followUpDays',
      'mode',
    ] as const)
      Object.assign(target, { [key]: old[key] });
    if (old.notes !== undefined) target.notes = old.notes;
    if (old.ects !== undefined) target.ects = old.ects;
    if (old.materialPlan !== undefined)
      target.materialPlan = structuredClone(old.materialPlan);
    const categoryIds = new Map<string, string>();
    for (const category of old.categories) {
      const existing = target.categories.find((c) => c.id === category.id);
      if (existing) Object.assign(existing, category);
      else target.categories.push(structuredClone(category));
      categoryIds.set(category.id, category.id);
    }
    for (const item of old.items) {
      const existing = target.items.find(
        (i) =>
          i.id === item.id || (item.source && i.source?.id === item.source.id),
      );
      if (existing)
        Object.assign(existing, {
          completion: item.completion,
          weightOverride: item.weightOverride,
          ...(item.overrides.includes('title') ? { title: item.title } : {}),
          ...(item.overrides.includes('relevant')
            ? { relevant: item.relevant }
            : {}),
        });
      else
        target.items.push({
          ...structuredClone(item),
          categoryId: categoryIds.get(item.categoryId)!,
        });
    }
  }
  return workspaceSchema.parse(next);
}
