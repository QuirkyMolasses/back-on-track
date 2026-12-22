import { describe, expect, it } from 'vitest';
import {
  newPageText,
  routinesDue,
} from '../packages/domain/src/project-routines';
import {
  projectFromProposal,
  projectProposalSchema,
} from '../packages/domain/src/agent-plans';
import {
  emptyWorkspace,
  workspaceSchema,
  type Project,
} from '../packages/domain/src/index';

const today = '2026-12-22';
const routine = (change = {}) => ({
  id: crypto.randomUUID(),
  title: 'Check job boards',
  urls: ['https://jobs.example.org/'],
  note: 'student software jobs',
  active: true,
  ...change,
});
const project = (change: Partial<Project> = {}): Project => ({
  id: crypto.randomUUID(),
  name: 'Find a job',
  dates: { startDate: '2026-12-01', deadline: null },
  deliverables: [],
  routines: [routine()],
  ...change,
});

describe('daily tasks', () => {
  it('finds only the lines that are new since the last check', () => {
    expect(
      newPageText(undefined, 'Jobs\nBackend intern\nFrontend dev'),
    ).toEqual({ first: true, newText: 'Jobs\nBackend intern\nFrontend dev' });
    expect(
      newPageText(
        'Jobs\nBackend intern\nFrontend dev',
        'Jobs\n  Data   engineer \nBackend intern\nok\nFrontend dev',
      ),
    ).toEqual({ first: false, newText: 'Data engineer' });
    expect(newPageText('Jobs\nA job', 'Jobs\nA job')).toEqual({
      first: false,
      newText: '',
    });
  });

  it('runs active tasks of ongoing projects once a day', () => {
    const active = project();
    const paused = project({ routines: [routine({ active: false })] });
    const ended = project({
      dates: { startDate: '2026-11-01', deadline: '2026-12-01' },
    });
    const later = project({
      dates: { startDate: '2027-01-01', deadline: null },
    });
    const due = routinesDue([active, paused, ended, later], [], today);
    expect(due.map(({ project }) => project.id)).toEqual([active.id]);
    const ran = [{ routineId: active.routines![0]!.id, date: today }];
    expect(routinesDue([active], ran, today)).toEqual([]);
    expect(
      routinesDue([active], [{ ...ran[0]!, date: '2026-12-21' }], today),
    ).toHaveLength(1);
  });

  it('creates offered daily tasks with their project, dropping unsafe addresses', () => {
    const created = projectFromProposal(
      projectProposalSchema.parse({
        name: 'Find a job',
        routines: [
          {
            title: 'Job boards',
            urls: [
              'https://jobs.example.org/',
              'http://insecure.example.org/',
              'https://user:pw@example.org/',
            ],
            note: 'student jobs',
          },
          { title: 'Write one application', note: 'One per day.' },
        ],
      }),
      today,
    );
    expect(created.routines).toMatchObject([
      {
        title: 'Job boards',
        urls: ['https://jobs.example.org/'],
        active: true,
      },
      { title: 'Write one application', urls: [], note: 'One per day.' },
    ]);
    expect(
      workspaceSchema.safeParse({ ...emptyWorkspace(), projects: [created] })
        .success,
    ).toBe(true);
  });
});
