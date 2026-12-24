import { describe, expect, it } from 'vitest';
import {
  linesWithLinks,
  newPageText,
  quietRun,
  newQuestions,
  routinesDue,
} from '../packages/domain/src/project-routines';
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
