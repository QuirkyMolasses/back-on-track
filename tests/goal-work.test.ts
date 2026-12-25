import { expect, it } from 'vitest';
import { goalContext } from '../apps/web/src/goal-work';
import {
  GOAL,
  goalContextSchema,
  type Wish,
} from '../packages/domain/src/goal-work';
import { BRIEF } from '../packages/domain/src/agent-brief';
import { agentResultSchema } from '../packages/domain/src/agent';
import { agentStreamEventSchema } from '../packages/domain/src/agent-stream';
import {
  keptRuns,
  routineRunSchema,
  type RoutineRun,
} from '../packages/domain/src/project-routines';

const routine = {
  ...{ id: crypto.randomUUID(), title: 'Work', urls: [], note: 'Focus' },
  ...{ active: true, agent: true as const },
};
const project = {
  id: crypto.randomUUID(),
  name: 'Goal',
  dates: { startDate: '2026-12-01', deadline: null },
  deliverables: [],
  routines: [routine],
};
const session = (day: number, change: Partial<RoutineRun> = {}) =>
  routineRunSchema.parse({
    ...{ id: crypto.randomUUID(), projectId: project.id },
    ...{ routineId: routine.id, date: '2026-12-01', project: 'Goal' },
    ...{ title: 'Work', note: '', pages: [], readAt: null },
    summary: `Result ${day} ${'x'.repeat(5_000)}`,
    ranAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
    goal: {
      ...{ notes: `Notes ${day}`, next: `Next ${day}`, sources: [] },
      document: { title: `Draft ${day}`, markdown: 'y'.repeat(20_000) },
    },
    ...change,
  });

it('starts a session from the newest notebook, results and feedback', () => {
  const wish = (projectId: string): Wish => ({
    ...{ id: crypto.randomUUID(), projectId, project: 'Goal', title: 'Mail' },
    ...{ why: '', how: '', status: 'built', reply: 'Use it' },
    ...{ askedAt: '2026-01-01T00:00:00Z', decidedAt: null },
  });
  const runs = Array.from({ length: 12 }, (_, day) => session(day + 1));
  runs[11]!.feedback = { helpful: false, text: 'Too long' };
  const check = session(20, { goal: undefined, summary: 'A new job' });
  const context = goalContext(
    project,
    routine,
    [...runs, check, session(30, { projectId: crypto.randomUUID() })],
    [wish(project.id), wish(crypto.randomUUID())],
  );
  expect(goalContextSchema.parse(context)).toEqual(context);
  expect(context).toMatchObject({
    ...{ notes: 'Notes 12', instructions: 'Focus' },
    document: { title: 'Draft 12' },
    checks: [{ summary: 'A new job' }],
    wishes: [{ title: 'Mail', status: 'built', reply: 'Use it' }],
  });
  expect(context.history).toHaveLength(GOAL.history);
  expect(context.history[0]!.feedback!.text).toBe('Too long');
});

it('keeps every session, but documents only of the latest', () => {
  const kept = keptRuns(
    Array.from({ length: GOAL.documents + 5 }, (_, day) => session(day + 1)),
  );
  expect(kept).toHaveLength(GOAL.documents + 5);
  expect(kept.filter(({ goal }) => goal!.document)).toHaveLength(
    GOAL.documents,
  );
  expect(kept.at(-1)!.goal).toMatchObject({ notes: 'Notes 1' });
});

it('accepts long or partly unusable briefs and drops empty wishes', () => {
  const reply = {
    ...{ type: 'done', answer: 'Done', proposals: [] },
    brief: { goal: 'g'.repeat(9_000), known: 7, next: ['CV', 3, ''] },
    wishes: [{ title: 'Read mail' }, { why: 'no title' }, 'text'],
  };
  const result = agentResultSchema.parse(agentStreamEventSchema.parse(reply));
  expect(result.brief!.goal).toHaveLength(BRIEF.goal);
  expect(result.brief).toMatchObject({ known: [], next: ['CV'], now: [] });
  expect(result.wishes).toEqual([{ title: 'Read mail', why: '', how: '' }]);
});
