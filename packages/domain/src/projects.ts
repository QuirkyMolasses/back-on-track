import { dayNumber } from './dates';
import { fitnessProgress, type FitnessState } from './fitness';
import type {
  FitnessChannel,
  ManualProcess,
  Process,
  Project,
  ProjectLink,
  Workspace,
} from './model';

export function projectProgress(project: Project, today: string) {
  let totalWeight = 0;
  let completedWeight = 0;
  let weightedDays = 0;
  const { startDate, deadline } = project.dates;
  const end = deadline === null ? null : dayNumber(deadline);
  const elapsed = Math.max(0, dayNumber(today) - dayNumber(startDate));
  for (const deliverable of project.deliverables) {
    totalWeight += deliverable.weight;
    if (deliverable.completedOn !== null) completedWeight += deliverable.weight;
    if (end !== null) {
      const days =
        deliverable.completedOn === null
          ? -elapsed
          : end - dayNumber(deliverable.completedOn);
      weightedDays += days * deliverable.weight;
    }
  }
  return {
    actual: totalWeight > 0 ? completedWeight / totalWeight : 0,
    daysDelta: end !== null && totalWeight > 0 ? weightedDays : null,
  };
}

export function manualProcessProgress(process: ManualProcess, today: string) {
  const { startDate, initialTarget, targets, entries } = process;
  let weeklyTarget = initialTarget;
  if (today < startDate) return { weeklyTarget, daysDelta: null };

  // Measure the balance in sevenths of a unit, as in the Fitness ledger.
  const current = dayNumber(today);
  let periodStart = dayNumber(startDate);
  let required = 0;
  for (const [effectiveOn, target] of Object.entries(targets).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (effectiveOn > today) break;
    const periodEnd = dayNumber(effectiveOn);
    required += (periodEnd - periodStart) * weeklyTarget;
    periodStart = periodEnd;
    weeklyTarget = target;
  }
  required += (current - periodStart) * weeklyTarget;
  const credited = Object.entries(entries).reduce(
    (total, [date, amount]) => (date <= today ? total + amount : total),
    0,
  );
  return { weeklyTarget, daysDelta: (credited * 7 - required) / weeklyTarget };
}

export function processPaces(
  processes: Process[],
  today: string,
  fitness: FitnessState | null,
) {
  const progress = fitness && fitnessProgress(fitness);
  return new Map(
    processes.map((process): [string, number | null] => {
      if (process.kind === 'manual')
        return [process.id, manualProcessProgress(process, today).daysDelta];
      if (!progress || !fitness) return [process.id, null];
      const channel = process.channel;
      if (channel === 'aerobic') return [process.id, progress.aerobicDays];
      return [
        process.id,
        fitness.targets.muscles[channel].enabled
          ? progress.muscles[channel]
          : null,
      ];
    }),
  );
}

export function projectPaces(
  projects: Project[],
  today: string,
  processes: ReadonlyMap<string, number | null>,
) {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const scores = new Map<string, number | null>();
  function score(project: Project): number | null {
    if (scores.has(project.id)) return scores.get(project.id) ?? null;
    // A validated workspace is acyclic. The placeholder also bounds recursion
    // while rendering any in-progress data independently of schema validation.
    scores.set(project.id, null);
    if (project.dates.deadline === null) return null;
    let combined = projectProgress(project, today).daysDelta;
    for (const link of project.links ?? []) {
      const child = link.kind === 'project' ? byId.get(link.id) : undefined;
      const days =
        link.kind === 'process'
          ? processes.get(link.id)
          : child && score(child);
      if (days !== null && days !== undefined)
        combined = (combined ?? 0) + days * link.weight;
    }
    const result =
      combined !== null && Number.isFinite(combined) ? combined : null;
    scores.set(project.id, result);
    return result;
  }
  projects.forEach(score);
  return scores;
}

export const fitnessProjectId = 'c3eded4a-0f0b-465f-8420-3c4041dc82a0';
const fitnessProcesses: Array<Extract<Process, { kind: 'fitness' }>> = [
  {
    id: '39a7cb82-ec20-4efb-85a3-4f932f938856',
    kind: 'fitness',
    channel: 'core',
    name: 'Abs (Core)',
  },
  {
    id: '79ae624c-32a9-4f35-b889-4129a78aed76',
    kind: 'fitness',
    channel: 'shoulders',
    name: 'Shoulders',
  },
  {
    id: '7c9433eb-b604-4cc7-9c46-8c5159c46970',
    kind: 'fitness',
    channel: 'aerobic',
    name: 'Aerobic activity',
  },
];

export function hasLinkedFitnessActivity(state: FitnessState) {
  return state.activities.some(
    (day) =>
      day.aerobicMinutes > 0 || day.muscles.core || day.muscles.shoulders,
  );
}

export function setupFitnessProject(
  workspace: Workspace,
  startedOn: string,
): Workspace {
  if (workspace.preferences.fitnessProjectInitialized) return workspace;
  const projects = workspace.projects ?? [];
  const processes = workspace.processes ?? [];
  return {
    ...workspace,
    preferences: { ...workspace.preferences, fitnessProjectInitialized: true },
    projects: projects.some((project) => project.id === fitnessProjectId)
      ? projects
      : [
          ...projects,
          {
            id: fitnessProjectId,
            name: 'Fitness',
            dates: { startDate: startedOn, deadline: null },
            deliverables: [],
            links: fitnessProcesses.map(({ id }) => ({
              id,
              kind: 'process',
              weight: 1,
            })),
          },
        ],
    processes: [
      ...processes,
      ...fitnessProcesses.filter(
        (seed) => !processes.some((p) => p.id === seed.id),
      ),
    ],
  };
}

export function removeProjectLinks(
  projects: Project[],
  kind: ProjectLink['kind'],
  id: string,
) {
  return projects.map((project) =>
    project.links?.some((link) => link.kind === kind && link.id === id)
      ? {
          ...project,
          links: project.links.filter(
            (link) => link.kind !== kind || link.id !== id,
          ),
        }
      : project,
  );
}

export function fitnessChannelEntries(
  state: FitnessState,
  channel: FitnessChannel,
) {
  return Object.fromEntries(
    state.activities.flatMap((day) => {
      const quantity =
        channel === 'aerobic'
          ? day.aerobicMinutes
          : day.muscles[channel]?.minutes;
      return quantity ? [[day.date, quantity]] : [];
    }),
  ) as Record<string, number>;
}
