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
        projects?: { name: string }[];
        questions?: { question: string; answer: string | null }[];
      };
    }[] = [];
    await page.route('**/api/{assistant,teams/internal}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      const body = route.request().postDataJSON() as (typeof bodies)[number];
      bodies.push(body);
      if (body.task.startsWith('Answer to'))
        await route.fulfill({
          json: { answer: 'Then start with the CV.', proposals: [] },
        });
      else
        await route.fulfill({
          json: {
            answer: 'Here is a plan for your application.',
            proposals: [],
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
    expect(followUp.context.projects?.map(({ name }) => name)).toEqual([
      'Internship application',
    ]);
    await expect(asked.getByText('Acme Robotics')).toBeVisible();

    // The project and its due dates are in Projects; the check-in lists them.
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await expect(page.getByText('Internship application')).toBeVisible();
    await expect(page.getByText('Unwanted step')).toHaveCount(0);
    await expect(
      page.getByRole('region', {
        name: 'Daily tasks · Internship application',
      }),
    ).toContainText('Check internship boards');
    await expect(page.locator('.project-due').first()).toContainText('Due on');
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    const agenda = page.getByRole('region', { name: 'Today’s check-in' });
    await expect(agenda.getByText('tomorrow')).toBeVisible();
    await expect(agenda.getByText('Update CV')).toBeVisible();
    await expect(agenda.getByText('Cover letter')).toBeVisible();

    // The daily push only knows the time.
    await page
      .getByRole('button', { name: 'Notifications', exact: true })
      .click();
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
    await saved.getByText(/^assistant_questions · 1 entries/).click();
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
      context: { canSearch?: boolean; web?: unknown[] };
    }[] = [];
    await page.route('**/api/{assistant,teams/internal}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      const body = route.request().postDataJSON() as (typeof bodies)[number];
      bodies.push(body);
      await route.fulfill({
        json: body.context.web
          ? { answer: 'The library opens at 9:00.', proposals: [] }
          : body.task.includes('library')
            ? {
                answer: 'Looking up the opening hours.',
                proposals: [],
                search: 'city library opening hours private-memory-word',
              }
            : { answer: 'Hello!', proposals: [] },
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

    // The agent asks for a search; the app searches and asks again.
    await question.fill('When does the city library open today?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('The library opens at 9:00.')).toBeVisible();
    await page.locator('details summary').last().click();
    await expect(
      page.getByRole('link', { name: /City library/ }).last(),
    ).toBeVisible();
    expect(bodies).toHaveLength(3);
    expect(bodies[2]!.context.canSearch).toBeUndefined();
    expect(bodies[2]!.context.web).toHaveLength(1);
    // Words the user did not type never reach the search engine.
    expect(
      await page.evaluate(
        () => (window as unknown as { searched: string[] }).searched,
      ),
    ).toEqual(['city library']);
  } finally {
    await backend.close();
  }
});

test('a new chat can start while another is still being answered', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    let release = () => {};
    const slowAnswer = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/{assistant,teams/internal}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      const body = route.request().postDataJSON() as { task: string };
      if (body.task.startsWith('Slow')) {
        await slowAnswer;
        await route.fulfill({
          json: { answer: 'The slow answer.', proposals: [] },
        });
      } else
        await route.fulfill({
          json: { answer: 'The quick answer.', proposals: [] },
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

    // While it is answered, typing goes on and a new chat can start.
    await question.fill('Quick question');
    await expect(question).toHaveValue('Quick question');
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('The quick answer.')).toBeVisible();
    const log = page.locator('.course-learn-log');
    await expect(log.getByText('Slow question')).toHaveCount(0);
    const chats = page.getByRole('navigation', { name: 'Earlier chats' });
    if (!(await chats.isVisible()))
      await page.getByRole('button', { name: 'Show chats' }).click();
    await expect(chats.getByText('answering…')).toBeVisible();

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

test('the internal team splits a question, shows its workers and merges their results', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    type Team = { role: string; workers?: number; results?: unknown[] };
    const teams: Team[] = [];
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    const external: string[] = [];
    page.on('request', (request) => {
      if (/\/api\/(teams|assistant)\/external/.test(request.url()))
        external.push(request.url());
    });
    await page.route('**/api/{assistant,teams/internal}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      const body = route.request().postDataJSON() as {
        task: string;
        context: { team: Team };
      };
      const { team } = body.context;
      teams.push(team);
      if (team.role === 'worker') {
        if (body.task === 'Look at B') await held;
        return route.fulfill({
          json: { answer: `Result of ${body.task}`, proposals: [] },
        });
      }
      return route.fulfill({
        json: team.results
          ? { answer: 'Take option A.', proposals: [] }
          : {
              answer: 'I split this.',
              proposals: [],
              subtasks: [
                {
                  title: 'Option A',
                  role: 'Critic',
                  instructions: 'Look at A',
                },
                { title: 'Option B', instructions: 'Look at B' },
              ],
            },
      });
    });
    await page.goto('/#assistant');
    const secret = 'E2E encryption passphrase 2026';
    await page.getByLabel('Encryption password', { exact: true }).fill(secret);
    await page.getByLabel('Repeat password').fill(secret);
    await page.getByRole('button', { name: 'Set up local encryption' }).click();
    await page.getByLabel('Your question').fill('Compare A and B');
    await page.getByRole('button', { name: 'Send question' }).click();
    const list = page.locator('.team-list');
    await expect(list).toContainText('1 of 2 subtasks done');
    await expect(list).toContainText('Critic: Option A');
    finish();
    await expect(page.getByText('Take option A.')).toBeVisible();
    await expect(list).toHaveCount(0);
    expect(teams.map(({ role }) => role)).toEqual([
      'leader',
      'worker',
      'worker',
      'leader',
    ]);
    expect(teams.at(-1)!.results).toHaveLength(2);
    expect(external).toEqual([]);
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});
