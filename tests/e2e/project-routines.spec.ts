import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('a project checks websites daily and leaves the news and reminders on the overview', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    workspace.projects = [
      {
        id: crypto.randomUUID(),
        name: 'Find a job',
        dates: { startDate: '2026-01-01', deadline: null },
        deliverables: [],
        routines: [
          {
            id: crypto.randomUUID(),
            title: 'Check job boards',
            urls: ['https://jobs.example.org/list'],
            note: 'student software jobs',
            active: true,
          },
          {
            id: crypto.randomUUID(),
            title: 'Send one application',
            urls: [],
            note: 'One application a day keeps the search moving.',
            active: true,
          },
        ],
      },
    ];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await backend.db.query(
      'insert into extension_connections(user_id,label,extension_id,token_hash,expires_at) values($1,$2,$3,$4,$5)',
      [
        fixtureAccount,
        'Routine fixture',
        'b'.repeat(32),
        'routine-token-hash',
        '2099-01-01T00:00:00Z',
      ],
    );
    // A stand-in for the extension's page reader; the test changes the page.
    await page.addInitScript(() => {
      Object.assign(window, {
        jobBoard: 'Jobs\nBackend intern at Initech\nAbout us',
        chrome: {
          runtime: {
            sendMessage: async (
              _id: string,
              request: { kind?: string; nonce: string; urls?: string[] },
            ) => {
              if (request.kind !== 'back-on-track/read-links') return null;
              return {
                version: 1,
                nonce: request.nonce,
                ok: true,
                pages: (request.urls ?? []).map((url) => ({
                  url,
                  title: 'Job board',
                  text: (window as unknown as { jobBoard: string }).jobBoard,
                })),
              };
            },
          },
        },
      });
    });
    const summaries: { task: string; links: { text: string }[] }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      const body = route.request().postDataJSON() as {
        task: string;
        context: { links?: { text: string }[] };
      };
      summaries.push({ task: body.task, links: body.context.links ?? [] });
      await route.fulfill({
        json: {
          answer:
            summaries.length === 1
              ? '- Backend intern at Initech'
              : `- **Data engineer at Acme** (new) https://jobs.example.org/${'x'.repeat(200)}`,
        },
      });
    });

    await page.goto('/#settings');
    await page
      .getByRole('button', {
        name: 'Set up encrypted cloud storage',
        exact: true,
      })
      .click();
    const dialog = page.getByRole('dialog');
    await dialog
      .getByLabel('Encryption password', { exact: true })
      .fill(password);
    await dialog
      .getByLabel('Confirm encryption password', { exact: true })
      .fill(password);
    await dialog
      .getByRole('button', { name: 'Encrypt existing content', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
    ).toBeVisible({ timeout: 20000 });

    // Opening the app runs the day's tasks once.
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    const results = page.getByRole('region', { name: 'Routines' });
    const board = results.getByRole('listitem', {
      name: 'Check job boards · Find a job',
    });
    await expect(
      board.locator('.markdown').getByText('Backend intern at Initech'),
    ).toBeVisible({
      timeout: 20000,
    });
    expect(summaries[0]!.task).toContain('student software jobs');
    const reminder = results.getByRole('listitem', {
      name: 'Send one application · Find a job',
    });
    await expect(
      reminder.getByText('One application a day keeps the search moving.'),
    ).toBeVisible();
    await reminder.getByRole('button', { name: 'Done' }).click();
    await board.getByRole('button', { name: 'Read' }).click();
    await expect(results).toHaveCount(0);

    // Reloading the same day does not check again.
    await page.reload();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
    ).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(3000);
    expect(summaries).toHaveLength(1);

    // The page changes; checking again shows only what is new.
    await page.evaluate(() => {
      (window as unknown as { jobBoard: string }).jobBoard =
        'Jobs\nData engineer at Acme\nBackend intern at Initech\nAbout us';
    });
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await page
      .getByRole('button', { name: 'Check now · Check job boards' })
      .click();
    await expect(
      page.getByText('Checked – the result is on the overview.'),
    ).toBeVisible();
    expect(summaries[1]!.links.map(({ text }) => text)).toEqual([
      'Data engineer at Acme',
    ]);
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(
      results.locator('.markdown').getByText('Data engineer at Acme'),
    ).toBeVisible();
    await results.getByText('Show new content').click();
    await expect(results.locator('pre')).toHaveText('Data engineer at Acme');
    // On a phone it is folded, and a long address does not widen the page.
    await page.setViewportSize({ width: 360, height: 780 });
    const answer = results.locator('.markdown');
    await expect(answer).toBeHidden();
    await results.locator('.fold > summary').click();
    await expect(answer).toBeVisible();
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll('.overview *')]
          .filter((part) => part.getBoundingClientRect().right > innerWidth + 1)
          .map((part) => part.outerHTML.slice(0, 80)),
      ),
    ).toEqual([]);
    await page.screenshot({
      path: test.info().outputPath('routines.png'),
      fullPage: true,
    });
  } finally {
    await backend.close();
  }
});

test('a found job is prepared with an adapted CV after one yes and sent after a second', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    workspace.projects = [
      {
        id: crypto.randomUUID(),
        name: 'Find a job',
        dates: { startDate: '2026-01-01', deadline: null },
        deliverables: [],
        routines: [
          {
            id: crypto.randomUUID(),
            title: 'Check job boards',
            urls: ['https://jobs.example.org/list'],
            note: 'student software jobs',
            active: true,
          },
        ],
      },
    ];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await backend.db.query(
      'insert into extension_connections(user_id,label,extension_id,token_hash,expires_at) values($1,$2,$3,$4,$5)',
      [
        fixtureAccount,
        'Routine fixture',
        'b'.repeat(32),
        'routine-token-hash',
        '2099-01-01T00:00:00Z',
      ],
    );
    // A stand-in for the extension's page reader; the test changes the page.
    await page.addInitScript(() => {
      Object.assign(window, {
        jobBoard: 'Jobs\nBackend intern at Initech\nAbout us',
        reads: 0,
        fills: [],
        presses: [],
        submits: [],
        chrome: {
          runtime: {
            sendMessage: async (
              _id: string,
              request: {
                kind?: string;
                nonce: string;
                urls?: string[];
                url?: string;
              },
            ) => {
              const reply = { version: 1, nonce: request.nonce, ok: true };
              const look = (path: string, controls: object[]) => ({
                ...reply,
                look: {
                  tabId: 7,
                  page: {
                    url: `https://jobs.example.org${path}`,
                    title: 'Job',
                    text: path === '/job/1' ? 'We use Rust.' : 'Apply here',
                    controls: controls.map((control, id) => ({
                      ...{ id, frameId: 0 },
                      ...control,
                    })),
                  },
                },
              });
              if (request.kind === 'back-on-track/application-look') {
                (window as unknown as { reads: number }).reads++;
                return look('/job/1', [
                  { kind: 'link', label: 'Imprint' },
                  { kind: 'button', label: 'Become one of us' },
                ]);
              }
              if (request.kind === 'back-on-track/application-press') {
                (window as unknown as { presses: unknown[] }).presses.push(
                  request,
                );
                return look('/form', [
                  { kind: 'field', label: 'Name', type: 'text' },
                ]);
              }
              if (request.kind === 'back-on-track/application-read') {
                return {
                  ...reply,
                  read: {
                    tabId: 7,
                    frameId: 0,
                    form: {
                      url: 'https://jobs.example.org/form',
                      title: 'Apply',
                      text: 'Backend intern',
                      fields: [
                        {
                          id: 0,
                          label: 'Name',
                          type: 'text',
                          required: true,
                        },
                        {
                          id: 1,
                          label: 'Salary',
                          type: 'text',
                          required: false,
                        },
                      ],
                    },
                    files: [
                      { id: 0, label: 'CV', accept: '.pdf', required: true },
                      { id: 1, label: 'Other', accept: '', required: false },
                    ],
                    consents: [{ id: 0, label: 'Privacy policy' }],
                  },
                };
              }
              if (request.kind === 'back-on-track/application-fill') {
                (window as unknown as { fills: unknown[] }).fills.push(request);
                return { ...reply, filled: [0], attached: [0, 1] };
              }
              if (request.kind === 'back-on-track/application-submit') {
                (window as unknown as { submits: unknown[] }).submits.push(
                  request,
                );
                return { ...reply, submitted: 'sent' };
              }
              if (request.kind !== 'back-on-track/read-links') return null;
              return {
                version: 1,
                nonce: request.nonce,
                ok: true,
                pages: (request.urls ?? []).map((url) => ({
                  url,
                  title: 'Job board',
                  text: (window as unknown as { jobBoard: string }).jobBoard,
                  links: [
                    {
                      text: 'Backend intern at Initech',
                      url: 'https://jobs.example.org/job/1',
                    },
                  ],
                })),
              };
            },
          },
        },
      });
    });
    const asked: {
      task: string;
      context: {
        links?: { text: string }[];
        path?: { controls: { id: number; label: string }[] };
        form?: {
          fields: unknown[];
          available: { id: string; name: string }[];
        };
        project: { documents: string };
      };
    }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      const body = route.request().postDataJSON() as (typeof asked)[number];
      asked.push(body);
      await route.fulfill({
        json: body.context.path
          ? {
              answer: 'On the way.',
              move:
                body.context.path.controls.length > 1
                  ? { do: 'press', id: 1 }
                  : { do: 'form', id: 0 },
            }
          : body.context.form
            ? {
                answer: 'Please add your salary.',
                fields: [
                  { id: 0, value: 'Kim Example' },
                  { id: 42, value: 'no such field' },
                ],
                // The CV is put in its place even if the model forgets it.
                files: [
                  {
                    id: 1,
                    document: body.context.form.available.find(
                      ({ name }) => name === 'cv.txt',
                    )!.id,
                  },
                ],
              }
            : body.task.includes('CV adapted to this posting')
              ? {
                  answer: 'Adapted.',
                  document: {
                    title: 'CV Kim Example',
                    markdown: '# Kim Example\n\n## Skills\n\n- Rust',
                  },
                }
              : asked.length === 1
                ? {
                    answer: 'Nothing else is new.',
                    nothingNew: true,
                    applications: [
                      {
                        title: 'Backend intern',
                        organization: 'Initech',
                        url: 'https://jobs.example.org/job/1',
                        reason: 'A student software job.',
                      },
                      {
                        title: 'Invented job',
                        url: 'https://jobs.example.org/job/2',
                      },
                    ],
                  }
                : {
                    answer: 'Nothing relevant.',
                    nothingNew: true,
                  },
      });
    });

    await page.goto('/#settings');
    await page
      .getByRole('button', {
        name: 'Set up encrypted cloud storage',
        exact: true,
      })
      .click();
    const dialog = page.getByRole('dialog');
    await dialog
      .getByLabel('Encryption password', { exact: true })
      .fill(password);
    await dialog
      .getByLabel('Confirm encryption password', { exact: true })
      .fill(password);
    await dialog
      .getByRole('button', { name: 'Encrypt existing content', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
    ).toBeVisible({ timeout: 20000 });

    // The project knows the user from an attached CV.
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await page
      .getByRole('button', { name: 'Assistant settings', exact: true })
      .click();
    await page
      .getByRole('combobox', { name: 'Active project' })
      .selectOption({ label: 'Find a job' });
    await page.keyboard.press('Escape');
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'cv.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('My name is Kim Example.'),
      });
    await expect(page.getByText('cv.txt').first()).toBeVisible();

    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    const offers = page.getByRole('region', { name: 'Applications' });
    const job = offers.getByRole('listitem', { name: 'Backend intern' });
    // It asks first: no page is opened and nothing is written before the yes.
    await expect(
      job.getByText('Shall I prepare this application?'),
    ).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(2_000);
    expect(asked).toHaveLength(1);
    expect(
      await page.evaluate(() => (window as unknown as { reads: number }).reads),
    ).toBe(0);
    await job.getByRole('button', { name: 'Yes, prepare it' }).click();
    await expect(
      job.getByText('Everything is prepared. Shall I send this application?'),
    ).toBeVisible({ timeout: 30000 });
    await expect(offers.getByText('Invented job')).toHaveCount(0);
    expect(asked[0]!.context.links![0]!.text).toContain(
      'Backend intern at Initech <https://jobs.example.org/job/1>',
    );
    // Nothing else was relevant, so there is no result to read.
    await expect(page.getByRole('region', { name: 'Routines' })).toHaveCount(0);
    const cv = asked.find(({ task }) => task.includes('CV adapted'))!;
    expect(cv.context.links![0]!.text).toContain('We use Rust.');
    expect(cv.context.project.documents).toContain('Kim Example');
    // The way was chosen by the assistant, without anything about the user.
    const steps = asked.filter(({ context }) => context.path);
    expect(steps).toHaveLength(2);
    expect(JSON.stringify(steps)).not.toContain('Kim Example');
    expect(
      await page.evaluate(
        () => (window as unknown as { presses: unknown[] }).presses,
      ),
    ).toMatchObject([{ tabId: 7, frameId: 0, id: 1 }]);
    const filling = asked.find(({ context }) => context.form)!;
    expect(filling.context.form!.available).toMatchObject([
      { id: 'cv', name: 'CV Initech' },
      { name: 'cv.txt' },
    ]);
    type Sent = {
      tabId: number;
      quiet?: boolean;
      consents: number[];
      values: unknown;
      files: { id: number; name: string; type: string; data: string }[];
    };
    const sent = (list: 'fills' | 'submits') =>
      page.evaluate(
        (name) => (window as unknown as Record<string, Sent[]>)[name]!,
        list,
      );
    const [fill] = await sent('fills');
    expect(fill).toMatchObject({
      ...{ tabId: 7, quiet: true, values: [{ id: 0, value: 'Kim Example' }] },
      files: [
        { id: 0, name: 'CV Initech.pdf', type: 'application/pdf' },
        { id: 1, name: 'cv.txt', type: 'text/plain' },
      ],
    });
    const decoded = (index: number) =>
      Buffer.from(fill!.files[index]!.data, 'base64url').toString('latin1');
    expect(decoded(0)).toMatch(/^%PDF-/);
    // The other document is the very file that was added.
    expect(decoded(1)).toBe('My name is Kim Example.');
    expect(await sent('submits')).toEqual([]);
    await expect(
      job.getByRole('region', { name: 'CV Kim Example' }),
    ).toContainText('Rust');
    await job.getByText('Still open: 1').click();
    await expect(job.getByText('Salary', { exact: true })).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath('offer.png'),
      fullPage: true,
    });
    await job.getByLabel('Privacy policy').check();
    await job.getByRole('button', { name: 'Yes, apply' }).click();
    await expect(offers).toHaveCount(0);
    expect(await sent('submits')).toMatchObject([{ tabId: 7, consents: [0] }]);
    const before = asked.length;

    // Later checks: a change that is not relevant, then no change at all.
    await page.evaluate(() => {
      (window as unknown as { jobBoard: string }).jobBoard += '\nImprint';
    });
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    for (let check = 0; check < 2; check++) {
      await page
        .getByRole('button', { name: 'Check now · Check job boards' })
        .click();
      await expect(
        page.getByText('Checked – nothing new for you.'),
      ).toBeVisible();
    }
    expect(asked).toHaveLength(before + 1);
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Routines' })).toHaveCount(0);
    await expect(offers).toHaveCount(0);
  } finally {
    await backend.close();
  }
});

test('a daily task asks on the overview and goes on once everything is answered', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    workspace.projects = [
      {
        id: crypto.randomUUID(),
        name: 'Find a job',
        dates: { startDate: '2026-01-01', deadline: null },
        deliverables: [],
        routines: [
          {
            id: crypto.randomUUID(),
            title: 'Check job boards',
            urls: ['https://jobs.example.org/list'],
            note: '',
            active: true,
          },
        ],
      },
    ];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await backend.db.query(
      'insert into extension_connections(user_id,label,extension_id,token_hash,expires_at) values($1,$2,$3,$4,$5)',
      [
        fixtureAccount,
        'Routine fixture',
        'b'.repeat(32),
        'routine-token-hash',
        '2099-01-01T00:00:00Z',
      ],
    );
    await page.addInitScript(() => {
      Object.assign(window, {
        chrome: {
          runtime: {
            sendMessage: async (
              _id: string,
              request: { kind?: string; nonce: string; urls?: string[] },
            ) =>
              request.kind === 'back-on-track/read-links'
                ? {
                    version: 1,
                    nonce: request.nonce,
                    ok: true,
                    pages: (request.urls ?? []).map((url) => ({
                      url,
                      title: 'Job board',
                      text: 'Backend intern at Initech',
                    })),
                  }
                : null,
          },
        },
      });
    });
    const asked = ['Which city?', 'Remote too?', 'From when?', 'Full time?'];
    const requests: {
      task: string;
      context: { questions?: { question: string; answer: string | null }[] };
    }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      requests.push(route.request().postDataJSON());
      // The first try to go on fails; the user can repeat it.
      if (requests.length === 2)
        await route.fulfill({ status: 400, json: { error: 'Busy' } });
      else
        await route.fulfill({
          json: {
            answer:
              requests.length === 1
                ? 'One job, but I am not sure.'
                : 'Initech in Karlsruhe fits.',
            questions: asked,
          },
        });
    });
    await page.goto('/#settings');
    await page
      .getByRole('button', {
        name: 'Set up encrypted cloud storage',
        exact: true,
      })
      .click();
    const dialog = page.getByRole('dialog');
    await dialog
      .getByLabel('Encryption password', { exact: true })
      .fill(password);
    await dialog
      .getByLabel('Confirm encryption password', { exact: true })
      .fill(password);
    await dialog
      .getByRole('button', { name: 'Encrypt existing content', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
    ).toBeVisible({ timeout: 20000 });
    await page.getByRole('button', { name: 'Overview', exact: true }).click();

    const agenda = page.getByRole('region', { name: 'Today’s check-in' });
    await agenda
      .getByRole('button', { name: '4 open questions for you' })
      .click({ timeout: 20000 });
    await expect(
      agenda.getByText(/^Check job boards · Find a job/),
    ).toHaveCount(4);
    await page.screenshot({
      path: test.info().outputPath('task-questions.png'),
    });
    for (const [question, answer] of [
      ['Which city?', 'Karlsruhe'],
      ['Remote too?', 'Yes'],
      ['From when?', 'March'],
    ] as const) {
      const row = agenda.getByRole('listitem').filter({ hasText: question });
      await row.getByRole('textbox').fill(answer);
      await row.getByRole('button', { name: 'Answer', exact: true }).click();
      await expect(row).toHaveCount(0);
    }
    // It waits for the last one.
    expect(requests).toHaveLength(1);
    await agenda.getByRole('button', { name: 'Skip: Full time?' }).click();
    await expect(agenda.getByRole('status')).toContainText('could not go on');
    await agenda.getByRole('button', { name: 'Try again' }).click();
    await expect(agenda.getByRole('status')).toContainText('is done');
    const last = requests.at(-1)!;
    expect(last.task).toContain('the user has now answered them');
    expect(last.context.questions).toHaveLength(4);
    expect(last.context.questions).toContainEqual({
      question: 'Which city?',
      answer: 'Karlsruhe',
    });
    expect(
      last.context.questions!.find(({ question }) => question === 'Full time?')!
        .answer,
    ).toContain('do not ask again');
    const results = page.getByRole('region', { name: 'Routines' });
    await expect(results.getByText('Initech in Karlsruhe fits.')).toBeVisible();
    await expect(results.getByText('One job, but I am not sure.')).toHaveCount(
      0,
    );
    // The same questions again are not shown again.
    await expect(
      agenda.getByRole('button', { name: /open question/ }),
    ).toHaveCount(0);
  } finally {
    await backend.close();
  }
});

test('the assistant works on a goal, learns from feedback and says what it is missing', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    workspace.projects = [
      {
        id: crypto.randomUUID(),
        name: 'Internship at Acme Robotics',
        dates: { startDate: '2026-01-01', deadline: null },
        deliverables: [
          {
            id: crypto.randomUUID(),
            title: 'Send application',
            weight: 1,
            completedOn: null,
          },
        ],
      },
    ];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await backend.db.query(
      'insert into extension_connections(user_id,label,extension_id,token_hash,expires_at) values($1,$2,$3,$4,$5)',
      [
        fixtureAccount,
        'Routine fixture',
        'b'.repeat(32),
        'routine-token-hash',
        '2099-01-01T00:00:00Z',
      ],
    );
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.addInitScript(() => {
      const queries: string[] = [];
      Object.assign(window, {
        queries,
        chrome: {
          runtime: {
            sendMessage: async (
              _id: string,
              request: { kind?: string; nonce: string; query?: string },
            ) => {
              if (request.kind !== 'back-on-track/web-search') return null;
              queries.push(request.query!);
              return {
                version: 1,
                nonce: request.nonce,
                ok: true,
                results: [
                  {
                    title: `Page ${queries.length}`,
                    url: `https://acme.example.org/${queries.length}`,
                    text: 'Robotics internships start in March.',
                  },
                ],
              };
            },
          },
        },
      });
    });
    type Work = {
      notes: string;
      searched: string[];
      history: { feedback?: { helpful: boolean; text: string } }[];
      wishes: { title: string; status: string; reply: string }[];
      document?: { title: string };
    };
    const requests: {
      task: string;
      context: {
        work: Work;
        web?: unknown[];
        canSearch?: boolean;
        questions?: { question: string; answer: string | null }[];
        brief?: unknown;
      };
    }[] = [];
    const sessions = [
      {
        approach: 'The letter is the next open deliverable.',
        answer: 'I drafted your **cover letter**.',
        document: { title: 'Cover letter', markdown: 'Dear Acme team' },
        questions: ['Which start date suits you?'],
        brief: { known: ['They start in March.'], next: ['Tailor the CV.'] },
        wishes: [
          {
            title: 'Read my calendar',
            why: 'I could not plan the interviews.',
            how: 'Import an ICS address.',
          },
        ],
      },
      {
        answer: 'The letter now says March.',
        brief: { known: ['March is confirmed.'], next: ['Tailor the CV.'] },
        wishes: [{ title: 'read my calendar!' }],
      },
      { answer: 'Your CV is tailored.' },
    ];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      requests.push(route.request().postDataJSON());
      const { web = [] } = requests.at(-1)!.context;
      // Two rounds of searching in the first session. Streamed, as the
      // service does, so that every field has to survive that way.
      const reply =
        requests.length <= 2
          ? {
              answer: 'Looking it up.',
              search: ['Acme secret-from-memory', 'Acme internship'][
                web.length
              ],
            }
          : { ...sessions[requests.length - 3] };
      await route.fulfill({
        contentType: 'text/event-stream',
        body: `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(reply) } }] })}\n\n`,
      });
    });
    await page.goto('/#settings');
    await page
      .getByRole('button', {
        name: 'Set up encrypted cloud storage',
        exact: true,
      })
      .click();
    const dialog = page.getByRole('dialog');
    await dialog
      .getByLabel('Encryption password', { exact: true })
      .fill(password);
    await dialog
      .getByLabel('Confirm encryption password', { exact: true })
      .fill(password);
    await dialog
      .getByRole('button', { name: 'Encrypt existing content', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
    ).toBeVisible({ timeout: 20000 });

    // One click and the first session starts by itself.
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await page
      .getByRole('button', { name: 'Let the assistant work on it' })
      .click();
    await expect(dialog.getByLabel('Title')).toHaveValue('Work on the goal');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    const results = page.getByRole('region', { name: 'Routines' });
    await expect(
      results.getByText('cover letter', { exact: true }),
    ).toBeVisible({ timeout: 20000 });
    await expect(results.getByText('Dear Acme team')).toBeVisible();
    await expect(results.getByText('Next time: Tailor the CV.')).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as unknown as { queries: string[] }).queries,
      ),
    ).toEqual(['acme', 'acme internship']);
    expect(requests[2]!.context.web).toHaveLength(2);

    // How it went about it, kept with the result.
    await page.getByText(/^What it did/).click();
    await expect(
      page.getByText('The letter is the next open deliverable.'),
    ).toBeVisible();
    await expect(page.getByText(/^Searched: acme/).first()).toBeVisible();

    // What it is missing: copied as a task, then decided.
    const wishes = page.getByRole('region', {
      name: 'What your assistant is missing',
    });
    await expect(wishes.getByText('I could not plan')).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath('goal.png'),
      fullPage: true,
    });
    await wishes
      .getByRole('button', { name: 'Copy as a building task' })
      .click();
    await expect(wishes.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      'Import an ICS address.',
    );
    await wishes.getByRole('textbox').fill('I tell you my dates instead');
    await wishes.getByRole('button', { name: 'Do without it' }).click();
    await expect(wishes).toHaveCount(0);

    // The answer lets it go on; a wish it repeats does not come back.
    const agenda = page.getByRole('region', { name: 'Today’s check-in' });
    await agenda
      .getByRole('button', { name: '1 open question for you' })
      .click();
    await agenda.getByRole('textbox').fill('March');
    await agenda.getByRole('button', { name: 'Answer', exact: true }).click();
    await expect(results.getByText('The letter now says March.')).toBeVisible({
      timeout: 20000,
    });
    await expect(results.getByText('Dear Acme team')).toHaveCount(0);
    const second = requests[3]!.context;
    expect(requests[3]!.task).toContain('the user has now answered them');
    expect(second.questions).toContainEqual({
      question: 'Which start date suits you?',
      answer: 'March',
    });
    expect(second.work).toMatchObject({
      notes: '',
      document: { title: 'Cover letter' },
      wishes: [
        {
          title: 'Read my calendar',
          status: 'declined',
          reply: 'I tell you my dates instead',
        },
      ],
    });
    expect(second.brief).toMatchObject({
      known: ['They start in March.'],
      next: ['Tailor the CV.'],
    });
    await expect(wishes).toHaveCount(0);

    // Feedback reaches the next session; its brief survives a poor reply.
    await results
      .getByRole('textbox', { name: /^What was good/ })
      .fill('Shorter please');
    await results.getByRole('button', { name: 'Not helpful' }).click();
    await expect(results).toHaveCount(0);
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await page.getByRole('button', { name: /^Work on it now/ }).click();
    await expect(page.getByText('Done – the result is')).toBeVisible({
      timeout: 20000,
    });
    expect(requests[4]!.context.work.history[0]!.feedback).toEqual({
      helpful: false,
      text: 'Shorter please',
    });
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await results
      .getByText('Its summary for the next message', { exact: true })
      .click();
    await expect(results.getByText('March is confirmed.')).toBeVisible();
    expect(requests).toHaveLength(5);
  } finally {
    await backend.close();
  }
});
