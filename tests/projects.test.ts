import { expect, it } from 'vitest';
import {
  applyWorkspaceChanges,
  emptyWorkspace,
  fitnessProjectId,
  manualProcessProgress,
  projectPaces,
  projectProgress,
  projectSchema,
  recoverLegacyWorkspace,
  setupFitnessProject,
  workspaceChanges,
  type ManualProcess,
  type Project,
  type Workspace,
} from '../packages/domain/src/index';

const project: Project = {
  id: crypto.randomUUID(),
  name: 'Portfolio',
  dates: { startDate: '2026-03-26', deadline: '2026-04-05' },
  deliverables: [
    {
      id: crypto.randomUUID(),
      title: 'Build',
      weight: 3,
      completedOn: '2026-03-31',
    },
    { id: crypto.randomUUID(), title: 'Review', weight: 1, completedOn: null },
  ],
};

it('compares weighted work with calendar days across a clock change and past the deadline', () => {
  expect(projectProgress(project, '2026-03-31')).toEqual({
    actual: 0.75,
    daysDelta: 10,
  });
  expect(projectProgress(project, '2026-04-05').daysDelta).toBe(5);
  expect(projectProgress(project, '2026-04-07').daysDelta).toBe(3);
});

const process: ManualProcess = {
  id: crypto.randomUUID(),
  kind: 'manual',
  name: 'Practice',
  unit: 'sessions',
  startDate: '2026-03-26',
  initialTarget: 7,
  targets: { '2026-03-29': 14 },
  entries: { '2026-03-27': 2 },
};

it('carries forward missed days and changes target prospectively across a clock change', () => {
  expect(manualProcessProgress(process, '2026-03-25').daysDelta).toBeNull();
  expect(manualProcessProgress(process, '2026-03-28').daysDelta).toBe(0);
  expect(manualProcessProgress(process, '2026-03-29')).toEqual({
    weeklyTarget: 14,
    daysDelta: -0.5,
  });
  expect(manualProcessProgress(process, '2026-03-30').daysDelta).toBe(-1.5);
});

it('sums weighted pace at each link and skips deadline-free subprojects', () => {
  const child: Project = {
    ...project,
    deliverables: [
      { ...project.deliverables[0]!, weight: 1, completedOn: '2026-04-01' },
    ],
  };
  const parent: Project = {
    ...project,
    id: crypto.randomUUID(),
    deliverables: [],
    links: [
      { kind: 'project', id: child.id, weight: 2 },
      { kind: 'process', id: process.id, weight: 1 },
    ],
  };
  const continuous: Project = {
    ...parent,
    id: crypto.randomUUID(),
    dates: { ...parent.dates, deadline: null },
  };
  const outer: Project = {
    ...parent,
    id: crypto.randomUUID(),
    links: [
      { kind: 'project', id: parent.id, weight: 3 },
      { kind: 'project', id: continuous.id, weight: 20 },
      { kind: 'project', id: child.id, weight: 2 },
      { kind: 'process', id: process.id, weight: 0.5 },
    ],
  };
  const paces = projectPaces(
    [child, parent, continuous, outer],
    '2026-04-01',
    new Map([[process.id, -2]]),
  );
  expect(paces.get(parent.id)).toBe(6);
  expect(paces.get(continuous.id)).toBeNull();
  expect(paces.get(outer.id)).toBe(25);
});

it('syncs independent dates and links, and rejects a concurrent cycle without losing other changes', () => {
  const child = { ...project, id: crypto.randomUUID(), deliverables: [] };
  const base: Workspace = {
    ...emptyWorkspace(),
    projects: [project, child],
    processes: [process],
  };
  const first: Workspace = {
    ...base,
    projects: [
      { ...project, links: [{ kind: 'project', id: child.id, weight: 1 }] },
      child,
    ],
    processes: [
      { ...process, entries: { ...process.entries, '2026-03-28': 1 } },
    ],
  };
  const second: Workspace = {
    ...base,
    projects: [
      project,
      { ...child, links: [{ kind: 'project', id: project.id, weight: 1 }] },
    ],
    processes: [
      { ...process, entries: { ...process.entries, '2026-03-29': 2 } },
    ],
  };
  const merged = applyWorkspaceChanges(first, workspaceChanges(base, second));
  expect(merged.conflicts).toHaveLength(1);
  expect(merged.workspace.projects).toEqual(first.projects);
  expect(merged.workspace.processes).toEqual([
    {
      ...process,
      entries: { ...process.entries, '2026-03-28': 1, '2026-03-29': 2 },
    },
  ]);
  expect(recoverLegacyWorkspace(second, base).processes).toEqual(
    second.processes,
  );
  const afterDelete = applyWorkspaceChanges(
    merged.workspace,
    workspaceChanges(merged.workspace, {
      ...merged.workspace,
      projects: [project],
    }),
  );
  expect(afterDelete.conflicts).toHaveLength(0);
  expect(afterDelete.workspace.projects?.[0]?.links ?? []).toEqual([]);
});

it('installs Fitness atomically and leaves a deleted Fitness project deleted on replay', () => {
  const initial = emptyWorkspace();
  const draft = setupFitnessProject(initial, '2026-04-01');
  const change = workspaceChanges(initial, draft);
  expect(change).toHaveLength(1);
  const synced = applyWorkspaceChanges(initial, change).workspace;
  expect(synced.projects?.[0]?.links).toHaveLength(3);
  expect(synced.processes).toHaveLength(3);
  const deleted = {
    ...synced,
    projects: synced.projects?.filter((p) => p.id !== fitnessProjectId),
  };
  expect(applyWorkspaceChanges(deleted, change).workspace.projects).toEqual([]);
});

it('keeps the finish-date result when a completed project is viewed later', () => {
  const completed = structuredClone(project);
  completed.deliverables[1]!.completedOn = '2026-04-06';
  expect(projectProgress(completed, '2026-05-01')).toEqual({
    actual: 1,
    daysDelta: 14,
  });
  completed.deliverables[1]!.completedOn = '2026-04-03';
  expect(projectProgress(completed, '2026-05-01').daysDelta).toBe(17);
});

it('tracks work for projects without a deadline and accepts same-day deadlines', () => {
  const noDeadline = {
    ...project,
    dates: { ...project.dates, deadline: null },
  };
  expect(projectProgress(noDeadline, '2026-05-01')).toEqual({
    actual: 0.75,
    daysDelta: null,
  });
  expect(
    projectProgress({ ...project, deliverables: [] }, '2026-05-01'),
  ).toEqual({ actual: 0, daysDelta: null });
  const oneDay = projectSchema.parse({
    ...project,
    dates: { startDate: '2026-03-31', deadline: '2026-03-31' },
  });
  expect(projectProgress(oneDay, '2026-03-31').daysDelta).toBe(0);
  expect(
    projectSchema.safeParse({
      ...oneDay,
      dates: { ...oneDay.dates, deadline: '2026-03-30' },
    }).success,
  ).toBe(false);
});
