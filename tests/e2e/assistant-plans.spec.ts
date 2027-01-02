import { openNotifications } from './navigation';
import { expect, test } from '@playwright/test';
import {
  addDays,
  emptyWorkspace,
  todayInBerlin,
} from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('the assistant offers a project, asks a question, reminds daily and shows all saved data', async ({
  context,
  page,
}) => {
  // Long by nature; the default limit is too tight on a busy computer.
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend();
  const today = todayInBerlin();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const bodies: {
      task: string;
      context: {
        today?: string;
        contents?: unknown[];
        questions?: { question: string; answer: string | null }[];
      };
    }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      const body = route.request().postDataJSON() as (typeof bodies)[number];
      bodies.push(body);
      if (body.task.startsWith('Answer to'))
        await route.fulfill({
          json: {
            answer: 'Then start with the CV.',
            questions: ['When can you start?'],
          },
        });
      else
        await route.fulfill({
          json: {
            answer: 'Here is a plan for your application.',
            project: {
              name: 'Internship application',
              startDate: today,
              deadline: addDays(today, 20),
              deliverables: [
                { title: 'Update CV', due: addDays(today, 1) },
                { title: 'Cover letter', due: addDays(today, 5) },
                { title: 'Unwanted step' },
              ],
              routines: [
                {
                  title: 'Check internship boards',
                  urls: ['https://jobs.example.org/interns'],
                  note: 'robotics internships',
                },
              ],
            },
            questions: ['Which company are you applying to?'],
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

    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const question = page.getByLabel('Your question');
    await question.fill('Help me apply for an internship');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect.poll(() => bodies[0]?.context.today).toBe(today);

    // The offered project can be edited before it is created.
    const offer = page.getByRole('region', { name: 'Suggested project' });
    await expect(offer).toBeVisible();
    await offer
      .getByRole('button', { name: 'Remove deliverable: Unwanted step' })
      .click();
    await expect(offer.getByText('robotics internships')).toBeVisible();
    await offer.getByRole('button', { name: 'Create project' }).click();
    await expect(offer.getByText('Created')).toBeVisible();
    await expect(
      offer.getByRole('button', { name: 'Create project' }),
    ).toHaveCount(0);

    // The follow-up question is answered right there; the answer goes back
    // to the assistant, which now also knows the new project.
    const asked = page.getByRole('region', {
      name: 'Follow-up question from the assistant',
    });
    await asked
      .getByLabel('Answer: Which company are you applying to?')
      .fill('Acme Robotics');
    await asked.getByRole('button', { name: 'Answer' }).click();
    await expect(page.getByText('Then start with the CV.')).toBeVisible();
    const followUp = bodies.at(-1)!;
    expect(followUp.task).toContain('Acme Robotics');
    expect(followUp.context.questions).toContainEqual({
      question: 'Which company are you applying to?',
      answer: 'Acme Robotics',
    });
    expect(JSON.stringify(followUp.context.contents)).toContain(
      'Projects with deliverables and dates: Internship application',
    );
    // The answered question is gone; the answer stands there as a message.
    await expect(
      asked.filter({ hasText: 'Which company are you applying to?' }),
    ).toHaveCount(0);
    await expect(
      page.locator('.course-learn-message.user', { hasText: 'Acme Robotics' }),
    ).toBeVisible();

    // The project and its due dates are in Projects; the check-in lists them.
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await expect(page.getByText('Internship application')).toBeVisible();
    await expect(page.getByText('Unwanted step')).toHaveCount(0);
    await expect(
      page.getByRole('region', {
        name: 'Routines · Internship application',
      }),
    ).toContainText('Check internship boards');
    // More routines, each in its own rhythm.
    const routines = page.getByRole('region', {
      name: 'Routines · Internship application',
    });
    for (const [title, days] of [
      ['Check the Apple jobs', '4'],
      ['Water the plants', '1'],
    ] as const) {
      await routines.getByRole('button', { name: 'Add routine' }).click();
      const form = page.getByRole('dialog');
      await form.getByLabel('Title').fill(title);
      await form.getByLabel(/^Every how many days/).fill(days);
      if (days === '4')
        await page.screenshot({ path: test.info().outputPath('form.png') });
      await form.getByRole('button', { name: 'Save' }).click();
      await expect(form).toHaveCount(0);
    }
    await expect(routines.getByRole('listitem')).toHaveCount(3);
    await expect(routines).toContainText('every 4 days · reminder');
    await expect(routines).toContainText('every day · reminder');
    await routines
      .getByRole('button', { name: 'Edit routine · Check the Apple jobs' })
      .click();
    await expect(page.getByLabel(/^Every how many days/)).toHaveValue('4');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await routines.screenshot({ path: test.info().outputPath('list.png') });
    await expect(page.locator('.project-due').first()).toContainText('Due on');
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    const agenda = page.getByRole('region', { name: 'Today’s check-in' });
    await expect(agenda.getByText('tomorrow')).toBeVisible();
    await expect(agenda.getByText('Update CV')).toBeVisible();
    await expect(agenda.getByText('Cover letter')).toBeVisible();

    // An open question is read and answered right there.
    await expect(agenda.getByText('When can you start?')).toHaveCount(0);
    await agenda
      .getByRole('button', { name: '1 open question for you' })
      .click();
    await page.setViewportSize({ width: 360, height: 780 });
    await agenda.getByLabel('Answer: When can you start?').fill('In March');
    // A slow server must not hold the page back.
    let arrived = () => {};
    const slow = new Promise<void>((resolve) => (arrived = resolve));
    await page.route(/\/api\/private-/, async (route) => {
      await slow;
      await route.fallback();
    });
    await page.screenshot({ path: test.info().outputPath('questions.png') });
    await agenda.getByRole('button', { name: 'Answer', exact: true }).click();
    await expect(
      agenda.getByRole('button', { name: /open question/ }),
    ).toHaveCount(0);
    await expect(agenda.getByText('Saving your answer …')).toBeVisible();
    arrived();
    await expect(agenda.getByText('Saving your answer …')).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 720 });

    // The daily push only knows the time.
    await openNotifications(page);
    const reminder = page.getByRole('region', { name: 'Daily check-in' });
    await reminder.getByLabel('Remind me daily').check();
    await expect(reminder.getByText('Saved.')).toBeVisible();
    await reminder.getByLabel('Time').fill('07:30');
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ minute_of_day: number; enabled: boolean }>(
              'select minute_of_day,enabled from daily_reminders where user_id=$1',
              [fixtureAccount],
            )
          ).rows[0],
      )
      .toEqual({ minute_of_day: 450, enabled: true });

    // Everything saved can be seen as it is stored.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const saved = page.getByRole('region', { name: 'Your saved data' });
    await saved.getByRole('button', { name: 'Show data' }).click();
    await saved.getByText(/^assistant_questions · 2 entries/).click();
    await expect(saved.locator('pre').first()).toContainText('Acme Robotics');
    await saved.getByText(/^_inbox_crypto/).click();
    await expect(saved.getByText('"privateKey": "(hidden)"')).toBeVisible();
    await saved.getByText(/^assistant_chats/).click();
    await expect(saved.getByText(/Encrypted record · version/)).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath('saved-data.png'),
      fullPage: true,
    });
    const vault = (
      await backend.db.query<{ payload: unknown }>(
        'select payload from private_vault_chunks where user_id=$1',
        [fixtureAccount],
      )
    ).rows;
    expect(JSON.stringify(vault)).not.toContain('Acme Robotics');
    expect(JSON.stringify(vault)).not.toContain('Internship application');
  } finally {
    await backend.close();
  }
});

test('the assistant decides by itself to search the web', async ({
  context,
  page,
}) => {
  // Many steps: on a busy computer they took more than 30 seconds.
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await backend.db.query(
      'insert into extension_connections(user_id,label,extension_id,token_hash,expires_at) values($1,$2,$3,$4,$5)',
      [
        fixtureAccount,
        'Web fixture',
        'a'.repeat(32),
        'fixture-token-hash',
        '2099-01-01T00:00:00Z',
      ],
    );
    // A stand-in for the paired extension: records the query it is given.
    await page.addInitScript(() => {
      const searched: string[] = [];
      Object.assign(window, {
        searched,
        chrome: {
          runtime: {
            sendMessage: async (
              _id: string,
              request: { kind?: string; nonce: string; query: string },
            ) => {
              if (request.kind !== 'back-on-track/web-search') return null;
              searched.push(request.query);
              return {
                version: 1,
                nonce: request.nonce,
                ok: true,
                results: [
                  {
                    title: 'City library',
                    url: 'https://library.example.org/hours',
                    text: 'Open 9:00 to 20:00.',
                  },
                ],
              };
            },
          },
        },
      });
    });
    const bodies: {
      task: string;
      context: {
        canSearch?: boolean;
        web?: unknown[];
        history?: unknown[];
        brief?: unknown;
        contents?: unknown[];
      };
    }[] = [];
    let answer = () => {};
    const answering = new Promise<void>((resolve) => (answer = resolve));
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      const body = route.request().postDataJSON() as (typeof bodies)[number];
      bodies.push(body);
      if (body.context.web) await answering;
      await route.fulfill({
        json: body.context.web
          ? {
              approach: 'The opening hours are on the library page.',
              answer: 'The library opens at 9:00.',
              brief: {
                goal: 'Visit the library',
                next: ['Go there at nine'],
              },
            }
          : body.task.includes('library')
            ? {
                approach: 'Opening hours change, so I look them up.',
                answer: 'Looking up the opening hours.',
                search: 'city library opening hours private-memory-word',
              }
            : { answer: 'Hello!' },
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
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const question = page.getByLabel('Your question');

    // No web needed: one request, no search.
    await question.fill('Say hello');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Hello!')).toBeVisible();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.context.canSearch).toBe(true);

    // The agent asks for a search; the app searches and asks again. What it
    // does is on screen while the answer is still being written.
    await question.fill('When does the city library open today?');
    await page.getByRole('button', { name: 'Send question' }).click();
    const live = page.getByRole('list', {
      name: 'What the assistant is doing',
    });
    await expect(live.getByRole('listitem')).toHaveText([
      'Opening hours change, so I look them up.',
      'Searched: city library',
      'Found: City library',
    ]);
    await page.screenshot({ path: test.info().outputPath('steps.png') });
    answer();
    await expect(page.getByText('The library opens at 9:00.')).toBeVisible();
    await expect(live).toHaveCount(0);
    // Afterwards it is folded under the answer.
    await page.getByText('What it did (4)').click();
    await expect(
      page.getByText('The opening hours are on the library page.'),
    ).toBeVisible();
    await page.getByText('Course documents', { exact: true }).last().click();
    await expect(
      page.getByRole('link', { name: /City library/ }).last(),
    ).toBeVisible();
    expect(bodies).toHaveLength(3);
    // It may go on looking, and knows what was said before.
    expect(bodies[2]!.context.canSearch).toBe(true);
    expect(bodies[2]!.context.history).toEqual([
      { question: 'Say hello', answer: 'Hello!' },
    ]);
    expect(bodies[2]!.context.web).toHaveLength(1);
    // Words the user did not type never reach the search engine.
    expect(
      await page.evaluate(
        () => (window as unknown as { searched: string[] }).searched,
      ),
    ).toEqual(['city library']);
    // The steps are saved with the chat.
    await expect(
      page.getByRole('button', { name: /^Say hello/ }),
    ).toBeVisible();
    await page.waitForTimeout(1_500);
    await page.reload();
    await page.getByRole('button', { name: /^Say hello/ }).click();
    await page.getByText('What it did (4)').click();
    await expect(page.getByText('Searched: city library')).toBeVisible();
    // So is its summary: not part of the chat, but there to look at, and
    // handed back with the next message.
    await expect(page.getByText('Go there at nine')).toBeHidden();
    await page.getByText('Its summary for the next message').click();
    await expect(page.getByText('Go there at nine')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('brief.png') });
    expect(bodies[2]!.context.brief).toBeUndefined();
    // Besides this chat itself and the built-in notes there is nothing to open.
    expect(bodies[2]!.context.contents).toMatchObject([
      { title: expect.stringMatching(/^This chat, .*: Say hello$/) },
      { id: 'note:core-global' },
      { id: 'note:method-global' },
    ]);
    await question.fill('Thanks');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect.poll(() => bodies.length).toBe(4);
    expect(bodies[3]!.context.brief).toMatchObject({
      goal: 'Visit the library',
      next: ['Go there at nine'],
    });
  } finally {
    await backend.close();
  }
});

test('a new chat can start while another is still being answered', async ({
  context,
  page,
}) => {
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    workspace.projects = [
      {
        ...{ id: crypto.randomUUID(), name: 'Robot arm', deliverables: [] },
        dates: { startDate: '2026-01-01', deadline: null },
      },
    ];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    let release = () => {};
    const slowAnswer = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      const body = route.request().postDataJSON() as { task: string };
      if (body.task.startsWith('Slow')) {
        await slowAnswer;
        await route.fulfill({
          json: { answer: 'The slow answer.' },
        });
      } else
        await route.fulfill({
          json: { answer: 'The quick answer.' },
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
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const question = page.getByLabel('Your question');
    await question.fill('Slow question');
    await page.getByRole('button', { name: 'Send question' }).click();

    // Every chat being answered is listed, also the one on screen.
    const chats = page.getByRole('navigation', { name: 'Earlier chats' });
    const list = page.getByRole('button', { name: 'Show chats' });
    // Right after a change of page neither may be there yet, so look again.
    const showChats = () =>
      expect(async () => {
        if (!(await chats.isVisible())) await list.click({ timeout: 500 });
        await expect(chats).toBeVisible({ timeout: 500 });
      }).toPass({ timeout: 15_000 });
    await showChats();
    await expect(chats.getByText('answering…')).toHaveCount(1);
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await question.fill('Slow second question');
    await page.getByRole('button', { name: 'Send question' }).click();
    await showChats();
    await expect(chats.getByText('answering…')).toHaveCount(2);
    await expect(chats.getByText('Slow question')).toBeVisible();
    await expect(chats.getByText('Slow second question')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('two.png') });

    // While it is answered, typing goes on and a new chat can start.
    await question.fill('Quick question');
    await expect(question).toHaveValue('Quick question');
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('The quick answer.')).toBeVisible();
    const log = page.locator('.course-learn-log');
    await expect(log.getByText('Slow question')).toHaveCount(0);
    await showChats();
    await expect(chats.getByText('answering…')).toHaveCount(2);

    // The same in the chat of a project.
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await page.getByRole('button', { name: 'Project assistant' }).click();
    const own = page.getByLabel('Your question');
    const sidebar = page.getByRole('button', { name: 'Open sidebar' });
    await own.fill('Slow project question');
    await page.getByRole('button', { name: 'Send question' }).click();
    if (await sidebar.isVisible()) await sidebar.click();
    await expect(chats.getByText('Slow project question')).toBeVisible();
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await expect(page.locator('.course-learn-log')).not.toContainText('Slow');
    if (await sidebar.isVisible()) await sidebar.click();
    await chats.getByText('Slow project question').click();
    await expect(page.locator('.course-learn-log')).toContainText(
      'Slow project question',
    );
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await showChats();
    await expect(chats.getByText('answering…')).toHaveCount(3);

    // The first chat finishes in the background and keeps its answer.
    release();
    await expect(chats.getByText('answering…')).toHaveCount(0);
    await expect(log.getByText('The slow answer.')).toHaveCount(0);
    await chats.getByText('Slow question').click();
    await expect(log.getByText('The slow answer.')).toBeVisible();
    await expect(log.getByText('The quick answer.')).toHaveCount(0);
  } finally {
    await backend.close();
  }
});

test('an old project chat gets the abilities added since', async ({
  context,
  page,
}) => {
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    workspace.projects = [
      {
        id: crypto.randomUUID(),
        name: 'Summer job',
        dates: { startDate: '2026-01-01', deadline: null },
        deliverables: [
          {
            id: crypto.randomUUID(),
            title: 'Send applications',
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
        'Web fixture',
        'a'.repeat(32),
        'fixture-token-hash',
        '2099-01-01T00:00:00Z',
      ],
    );
    // The first search finds a page, the second nothing.
    await page.addInitScript(() => {
      let count = 0;
      Object.assign(window, {
        chrome: {
          runtime: {
            sendMessage: async (
              _id: string,
              request: { kind?: string; nonce: string },
            ) =>
              request.kind === 'back-on-track/web-search'
                ? {
                    version: 1,
                    nonce: request.nonce,
                    ok: true,
                    results: count++
                      ? []
                      : [
                          {
                            title: 'Harbour cafe',
                            url: 'https://cafe.example.org/jobs',
                            text: 'Summer staff wanted.',
                          },
                        ],
                  }
                : null,
          },
        },
      });
    });
    type Body = {
      task: string;
      context: {
        canSearch?: boolean;
        web?: unknown[];
        searchProblem?: string;
        contents?: unknown[];
        memoryPlaces?: { places: { id: string }[] };
      };
    };
    const bodies: Body[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      const body = route.request().postDataJSON() as Body;
      bodies.push(body);
      const { web, searchProblem } = body.context;
      await route.fulfill({
        json:
          bodies.length === 1
            ? { answer: 'I have no search tool here.' }
            : web
              ? {
                  answer: 'The harbour cafe is hiring.',
                  questions: ['When can you start?'],
                }
              : searchProblem
                ? {
                    answer: 'The search found nothing.',
                    questions: ['Which city?'],
                  }
                : { answer: 'One moment.', proposals: [], search: 'jobs' },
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
    const openProject = async () => {
      await page.getByRole('button', { name: 'Projects', exact: true }).click();
      await page
        .getByRole('button', { name: /Project assistant/ })
        .first()
        .click();
    };
    await openProject();
    await page.getByLabel('Your question').fill('Which jobs are open?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('I have no search tool here.')).toBeVisible();

    // The chat is opened again later and the same question asked once more.
    await page.waitForTimeout(1_500);
    await page.reload();
    await openProject();
    await page
      .getByRole('navigation', { name: 'Earlier chats' })
      .locator('.assistant-history-open')
      .click();
    await expect(page.getByText('I have no search tool here.')).toBeVisible();
    await page.getByRole('button', { name: 'Ask again' }).click();
    await expect(page.getByText('The harbour cafe is hiring.')).toBeVisible();
    expect(bodies).toHaveLength(3);
    expect(bodies[1]!.task).toBe('Which jobs are open?');
    expect(bodies[1]!.context.canSearch).toBe(true);
    expect(JSON.stringify(bodies[1]!.context.contents)).toContain(
      'Projects with deliverables and dates: Summer job',
    );
    // Its own memory and the global one, nothing of other places.
    expect(bodies[1]!.context.memoryPlaces!.places.map(({ id }) => id)).toEqual(
      ['global', `project:${workspace.projects[0]!.id}`],
    );
    expect(bodies[2]!.context.web).toHaveLength(1);
    await page.screenshot({ path: test.info().outputPath('project.png') });

    // Its question is answered right there; a search without results is said.
    const card = page.locator('.course-learn-thread');
    await expect(card.getByText('When can you start?')).toBeVisible();
    await card.getByRole('textbox').fill('In June');
    await card.getByRole('button', { name: /^(Send|Save|Answer)/ }).click();
    await expect(page.getByText('The search found nothing.')).toBeVisible();
    await expect(card.getByText('When can you start?')).toHaveCount(1);
    // Skipping puts a question away and sends nothing.
    const sent = bodies.length;
    await page.screenshot({ path: test.info().outputPath('asked.png') });
    await card.getByRole('button', { name: 'Skip: Which city?' }).click();
    await expect(card.getByRole('textbox')).toHaveCount(0);
    await expect(card.getByText('Which city?')).toHaveCount(0);
    expect(bodies).toHaveLength(sent);
    expect(bodies[3]!.task).toContain('In June');
    expect(bodies[4]!.context.searchProblem).toContain('It found no pages.');
  } finally {
    await backend.close();
  }
});
