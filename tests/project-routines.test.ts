import { describe, expect, it } from 'vitest';
import {
  linesWithLinks,
  keptRuns,
  newPageText,
  ROUTINE_RUNS,
  type RoutineRun,
  quietRun,
  newQuestions,
  routinesDue,
} from '../packages/domain/src/project-routines';
import {
  applyWorkspaceChanges,
  workspaceChanges,
} from '../packages/domain/src/workspace-sync';
import {
  projectFromProposal,
  projectProposalSchema,
} from '../packages/domain/src/agent-plans';
import { newApplications } from '../packages/domain/src/applications';
import { pageLinks } from '../packages/domain/src/web-links';
import { agentResultSchema } from '../packages/domain/src/agent';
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
    const ran = [
      { routineId: active.routines![0]!.id, date: today, pages: [] },
    ];
    expect(routinesDue([active], ran, today)).toEqual([]);
    expect(
      routinesDue([active], [{ ...ran[0]!, date: '2026-12-21' }], today),
    ).toHaveLength(1);
  });

  const run = (date: string, change: Partial<RoutineRun> = {}): RoutineRun => ({
    id: crypto.randomUUID(),
    projectId: crypto.randomUUID(),
    routineId: crypto.randomUUID(),
    ...{ date, project: 'Find a job', title: 'Check', note: '', pages: [] },
    ...{ summary: null, ranAt: `${date}T08:00:00.000Z`, readAt: null },
    ...change,
  });
  const failed = {
    ...{ url: 'https://jobs.example.org/', title: 'Jobs', newText: '' },
    ...{ first: false, error: 'No extension' },
  };

  it('runs several routines of a project, each in its own rhythm', () => {
    const daily = routine();
    const fourth = routine({ everyDays: 4 });
    const both = project({ routines: [daily, fourth] });
    const due = (day: string, runs: RoutineRun[]) =>
      routinesDue([both], runs, day).map(({ routine }) => routine.id);
    expect(due(today, [])).toEqual([daily.id, fourth.id]);
    const ran = [
      run(today, { routineId: daily.id }),
      run(today, { routineId: fourth.id }),
    ];
    expect(due(today, ran)).toEqual([]);
    expect(due('2026-12-25', ran)).toEqual([daily.id]);
    expect(due('2026-12-26', ran)).toEqual([daily.id, fourth.id]);
    // Days on which the app stayed closed do not matter.
    expect(due('2027-01-09', ran)).toEqual([daily.id, fourth.id]);
  });

  it('tries a check that read no page again the next day', () => {
    const fourth = routine({ everyDays: 4 });
    const own = project({ routines: [fourth] });
    const due = (pages: RoutineRun['pages'], day: string) =>
      routinesDue([own], [run(today, { routineId: fourth.id, pages })], day)
        .length;
    expect(due([failed], today)).toBe(0);
    expect(due([failed], '2026-12-23')).toBe(1);
    const read = { ...failed, error: undefined };
    expect(due([failed, read], '2026-12-23')).toBe(0);
  });

  it('keeps the last working run of a rare routine', () => {
    const rare = run('2026-11-01');
    const older = run('2026-10-01', { routineId: rare.routineId });
    const daily = run(today).routineId;
    const many = Array.from({ length: ROUTINE_RUNS.kept }, () =>
      run(today, { routineId: daily }),
    );
    const kept = keptRuns([older, rare, ...many]);
    expect(kept).toHaveLength(ROUTINE_RUNS.kept + 1);
    expect(kept.at(-1)).toBe(rare);
  });

  it('takes the rhythm of an offered routine, but no impossible one', () => {
    const { routines } = projectFromProposal(
      projectProposalSchema.parse({
        name: 'Find a job',
        routines: [
          { title: 'Every 4 days', everyDays: 4 },
          { title: 'Daily', everyDays: 1 },
          { title: 'Impossible', everyDays: 0.5 },
        ],
      }),
      today,
    );
    expect(routines!.map(({ everyDays }) => everyDays)).toEqual([
      4,
      undefined,
      undefined,
    ]);
  });

  it('saves every change to the routines and due dates of an existing project', () => {
    const base = project({ routines: undefined });
    const [one, two] = [routine(), routine({ everyDays: 4 })];
    const step = { id: crypto.randomUUID(), title: 'CV', weight: 1 };
    const open = { ...step, completedOn: null };
    let saved = workspaceSchema.parse({
      ...emptyWorkspace(),
      projects: [base],
    });
    for (const change of [
      { routines: [one] },
      { routines: [one, two] },
      { routines: [{ ...one, active: false, everyDays: 7 }, two] },
      { routines: [one, { ...two, urls: [], note: 'New', title: 'Other' }] },
      { routines: [two] },
      { routines: undefined },
      { deliverables: [open] },
      { deliverables: [{ ...open, due: '2026-12-30' }] },
      { deliverables: [{ ...open, due: '2027-01-02' }] },
      { deliverables: [open] },
    ]) {
      const next = workspaceSchema.parse({
        ...saved,
        projects: [{ ...saved.projects![0]!, ...change }],
      });
      const result = applyWorkspaceChanges(
        saved,
        workspaceChanges(saved, next),
      );
      expect(result.conflicts).toEqual([]);
      expect(result.workspace.projects).toEqual(next.projects);
      saved = result.workspace;
    }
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

describe('applications found by a daily check', () => {
  const html = `<nav><a href="/">Home</a></nav>
    <a class="card" href="/job/1?a=1&amp;b=2"><h3>Data <b>engineer</b></h3><p>Acme</p></a>
    <a href='https://other.example.org/job/2#top'>Backend intern</a>
    <a href="http://insecure.example.org/job/3">Insecure job</a>
    <a href="javascript:alert(1)">Script job</a>`;
  const links = pageLinks(html, 'https://jobs.example.org/list');

  it('reads the public links of a page', () => {
    expect(links).toEqual([
      { text: 'Home', url: 'https://jobs.example.org/' },
      {
        text: 'Data engineer Acme',
        url: 'https://jobs.example.org/job/1?a=1&b=2',
      },
      { text: 'Backend intern', url: 'https://other.example.org/job/2' },
    ]);
  });

  it('puts the link behind the line it belongs to, once', () => {
    expect(
      linesWithLinks('Data engineer\nAcme\nBackend intern\nAbout', links),
    ).toBe(
      'Data engineer <https://jobs.example.org/job/1?a=1&b=2>\nAcme\nBackend intern <https://other.example.org/job/2>\nAbout',
    );
  });

  it('accepts only links that were on the page and not offered before', () => {
    const { applications } = agentResultSchema.parse({
      answer: 'Two jobs',
      applications: [
        {
          title: 'Data engineer',
          url: 'https://jobs.example.org/job/1?a=1&b=2',
        },
        { title: 'Made up', url: 'https://jobs.example.org/job/99' },
        { title: 'No address' },
        { title: 'Backend intern', url: 'https://other.example.org/job/2' },
        { title: 'Twice', url: 'https://jobs.example.org/job/1?a=1&b=2' },
      ],
    });
    expect(applications).toHaveLength(4);
    expect(
      newApplications(applications!, links, [
        { url: 'https://other.example.org/job/2' },
      ]).map(({ title }) => title),
    ).toEqual(['Data engineer']);
  });

  it('is quiet only when nothing was found and nothing failed', () => {
    const page = {
      url: 'https://jobs.example.org/',
      title: 'Jobs',
      newText: '',
      first: false,
    };
    expect(quietRun({ pages: [page] })).toBe(true);
    expect(quietRun({ pages: [page, { ...page, newText: 'A job' }] })).toBe(
      false,
    );
    expect(quietRun({ pages: [{ ...page, error: 'No answer' }] })).toBe(false);
    // Reminders have no pages and always show.
    expect(quietRun({ pages: [] })).toBe(false);
  });

  it('keeps every new question, but asks nothing twice', () => {
    const many = Array.from({ length: 12 }, (_, i) => `Question ${i}?`);
    const { questions } = agentResultSchema.parse({
      answer: 'A few questions',
      questions: [...many, '', 7],
    });
    expect(questions).toEqual(many);
    expect(
      newQuestions(
        ['Which city?', 'which  CITY', 'Remote too?', '?!'],
        ['Remote, too?'],
      ),
    ).toEqual(['Which city?']);
  });
});
