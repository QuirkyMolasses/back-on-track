import { describe, expect, it } from 'vitest';
import {
  dailyAgenda,
  projectFromProposal,
  projectsForAgent,
  projectProposalSchema,
} from '../packages/domain/src/agent-plans';
import { agentResultSchema } from '../packages/domain/src/agent';
import { workspaceSchema, emptyWorkspace } from '../packages/domain/src/index';
import type { Project } from '../packages/domain/src/index';

const today = '2026-12-22';
const project = (change: Partial<Project> = {}): Project => ({
  id: crypto.randomUUID(),
  name: 'Thesis',
  dates: { startDate: '2026-12-01', deadline: '2027-01-02' },
  deliverables: [
    {
      id: crypto.randomUUID(),
      title: 'Outline',
      weight: 1,
      completedOn: null,
      due: '2026-12-20',
    },
    {
      id: crypto.randomUUID(),
      title: 'Draft',
      weight: 2,
      completedOn: null,
      due: '2026-12-24',
    },
    {
      id: crypto.randomUUID(),
      title: 'Done part',
      weight: 1,
      completedOn: '2026-12-10',
      due: '2026-12-21',
    },
    {
      id: crypto.randomUUID(),
      title: 'Later',
      weight: 1,
      completedOn: null,
      due: '2027-02-01',
    },
  ],
  ...change,
});

describe('assistant plans', () => {
  it('reads project offers and questions from the reply, dropping bad ones', () => {
    const reply = agentResultSchema.parse({
      answer: 'Here is a plan.',
      proposals: [],
      project: {
        name: 'Apply for the internship',
        deadline: '2027-01-15',
        deliverables: [{ title: 'CV', due: '2027-01-05' }],
      },
      questions: ['Which company?'],
    });
    expect(reply.project?.name).toBe('Apply for the internship');
    expect(reply.questions).toEqual(['Which company?']);
    expect(
      agentResultSchema.parse({
        answer: 'x',
        proposals: [],
        project: { deliverables: 'none' },
        questions: 'not a list',
      }),
    ).toMatchObject({ project: undefined, questions: [] });
  });

  it('turns an accepted offer into a valid project', () => {
    const created = projectFromProposal(
      projectProposalSchema.parse({
        name: 'Apply',
        startDate: '2027-03-01',
        deadline: '2026-01-01',
        deliverables: [{ title: 'CV', due: '2027-01-05' }, { title: 'Letter' }],
      }),
      today,
    );
    // A deadline before the start is dropped instead of failing.
    expect(created.dates).toEqual({ startDate: '2027-03-01', deadline: null });
    expect(created.deliverables).toMatchObject([
      { title: 'CV', due: '2027-01-05', weight: 1, completedOn: null },
      { title: 'Letter', weight: 1, completedOn: null },
    ]);
    expect(created.deliverables[1]).not.toHaveProperty('due');
    expect(
      workspaceSchema.safeParse({ ...emptyWorkspace(), projects: [created] })
        .success,
    ).toBe(true);
  });

  it('lists overdue and upcoming deliverables and close deadlines', () => {
    const agenda = dailyAgenda(
      [
        project(),
        project({
          name: 'Far away',
          dates: { startDate: '2026-12-01', deadline: '2027-06-01' },
          deliverables: [],
        }),
      ],
      today,
    );
    expect(agenda.map(({ title, days }) => [title, days])).toEqual([
      ['Outline', -2],
      ['Draft', 2],
      ['Thesis', 11],
    ]);
  });

  it('tells the agent about ongoing projects without ids', () => {
    const [summary] = projectsForAgent([project()], today);
    expect(summary).toMatchObject({
      name: 'Thesis',
      deadline: '2027-01-02',
      deliverables: expect.arrayContaining([
        { title: 'Done part', due: '2026-12-21', done: true },
      ]),
    });
    expect(JSON.stringify(summary)).not.toMatch(/"id"/);
  });
});
