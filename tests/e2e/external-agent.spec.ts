import { expect, test, type Page } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { fixtureCourse } from '../helpers';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

/** Sets up the encrypted account and opens the assistant. */
async function openAssistant(page: Page) {
  await page.goto('/#settings');
  await page
    .getByRole('button', {
      name: 'Set up encrypted cloud storage',
      exact: true,
    })
    .click();
  const setup = page.getByRole('dialog');
  await setup.getByLabel('Encryption password', { exact: true }).fill(password);
  await setup
    .getByLabel('Confirm encryption password', { exact: true })
    .fill(password);
  await setup
    .getByRole('button', { name: 'Encrypt existing content', exact: true })
    .click();
  await expect(
    page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
  ).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Assistant', exact: true }).click();
}

test('the external agent works in steps with its own memory, shows the credit and knows nothing of the app', async ({
  context,
  page,
}, testInfo) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    workspace.courses = [fixtureCourse({ name: 'Secret course name' })];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await page.route('**/api/assistant', (route) =>
      route.fulfill({ json: { available: true } }),
    );
    const steps: { system: string; prompt: string; model?: string }[] = [];
    const replies = [
      'I start with the outline.\n<remember>Studies chemistry</remember><document title="Battery thesis"/><section title="1 Introduction">Solid electrolytes</section><model id="alias.complex-claude"/>',
      null, // the paid model is refused: no credit
      '<append title="1 Introduction">matter.</append>',
      'The thesis **is ready**.<done/>',
      'Second answer.<done/>',
    ];
    await page.route('**/api/assistant/external', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({
          json: {
            local: 'alias.complex-local',
            models: [{ id: 'alias.complex-claude', input: 4.4, output: 22 }],
            credit: {
              limit: 5,
              spent: 1.25,
              remaining: 3.75,
              resetAt: '2027-01-01T00:00:00Z',
            },
          },
        });
      const body = route.request().postDataJSON();
      const reply = replies[steps.push(body) - 1];
      if (reply === null)
        return route.fulfill({ status: 402, json: { error: 'No credit' } });
      return route.fulfill({
        contentType: 'text/event-stream',
        body: [
          { choices: [{ delta: { reasoning_content: 'hidden' } }] },
          { choices: [{ delta: { content: reply } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(''),
      });
    });

    await openAssistant(page);
    await page.getByRole('button', { name: 'External agent' }).click();
    const status = page.locator('.external-status');
    await expect(status).toContainText('$3.75 of $5.00 left');
    await expect(status).toContainText('local (free)');

    await page.getByLabel('Your question').fill('Write a battery thesis');
    await page.getByRole('button', { name: 'Send question' }).click();
    const log = page.getByRole('log');
    await expect(log).toContainText('The thesis is ready.');
    const document = page.getByRole('region', { name: 'Battery thesis' });
    await expect(document).toContainText('Solid electrolytes matter.');
    expect(steps).toHaveLength(4);
    expect(steps.map(({ model }) => model)).toEqual([
      undefined,
      'alias.complex-claude',
      undefined,
      undefined,
    ]);
    expect(steps[0]!.system).toContain('independent senior researcher');
    // The refused model is not offered again; what was learned is.
    expect(steps[2]!.prompt).toContain('No external model can be used now');
    expect(steps[2]!.prompt).toContain('Studies chemistry');
    expect(JSON.stringify(steps)).not.toContain('Secret course name');
    await page.screenshot({
      path: testInfo.outputPath('external-agent.png'),
      fullPage: true,
    });

    // The instructions are visible and can be changed.
    await page.getByRole('button', { name: 'External agent settings' }).click();
    const settings = page.getByRole('dialog');
    const preprompt = settings.getByLabel('Preprompt', { exact: true });
    await expect(preprompt).toHaveValue(/Take the lead/);
    await expect(settings).toContainText('Studies chemistry');
    await preprompt.fill('Only write haiku.');
    await settings.getByRole('button', { name: /^Save/ }).click();
    await expect(
      settings.getByRole('button', { name: 'Restore the original' }),
    ).toBeVisible();
    await settings.getByRole('button', { name: 'Close' }).click();

    // A new chat still has the memory, not the other chat.
    await page
      .getByRole('button', { name: 'New chat', exact: true })
      .first()
      .click();
    await page.getByLabel('Your question').fill('Another topic');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(log).toContainText('Second answer.');
    expect(steps[4]!.system).toContain('Only write haiku.');
    expect(steps[4]!.system).not.toContain('independent senior researcher');
    expect(steps[4]!.prompt).toContain('Studies chemistry');
    expect(steps[4]!.prompt).not.toContain('Solid electrolytes');

    // Back to the assistant: its chats do not contain the agent's.
    await page.getByRole('button', { name: 'To the assistant' }).click();
    await expect(page.getByText('Write a battery thesis')).toHaveCount(0);
    await page.getByRole('button', { name: 'External agent' }).click();
    // Phones start with the list of chats closed.
    const list = page.getByRole('button', { name: 'Show chats' });
    if (await list.isVisible()) await list.click();
    await page.getByRole('button', { name: /^Write a battery thesis/ }).click();
    await expect(document).toContainText('Solid electrolytes matter.');
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});

test('the external agent goes on by itself until it is finished, and the assistant reads its work', async ({
  context,
  page,
}) => {
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const steps: { prompt: string }[] = [];
    let hold = false;
    let release = () => {};
    const replies = [
      'I will write the introduction next.', // announced, not done
      503, // the service is busy
      '<section title="1 Introduction">Glacier ions</section>',
      ...Array.from(
        { length: 62 },
        (_, index) => `<append title="1 Introduction">Part ${index}.</append>`,
      ),
      '<note>Cells crack</note>All chapters are written.<done/>',
    ];
    await page.route('**/api/assistant/external', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({
          json: { local: 'local-model', models: [], credit: null },
        });
      const reply = replies[steps.push(route.request().postDataJSON()) - 1];
      if (hold && steps.length > 10)
        await new Promise<void>((resolve) => (release = resolve));
      if (typeof reply !== 'string')
        return route.fulfill({
          status: reply ?? 500,
          json: { error: 'The service is busy' },
        });
      return route.fulfill({
        contentType: 'text/event-stream',
        body: [
          { choices: [{ delta: { content: reply } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(''),
      });
    });
    const asked: {
      library: { excerpts: string; researches: unknown[] };
    }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      asked.push(route.request().postDataJSON().context);
      return route.fulfill({
        json: { answer: 'It says ions.', proposals: [] },
      });
    });
    await openAssistant(page);
    await page.getByRole('button', { name: 'External agent' }).click();
    hold = true;
    await page.getByLabel('Your question').fill('Write a glacier thesis');
    await page.getByRole('button', { name: 'Send question' }).click();
    const log = page.getByRole('log');
    await expect(log).toContainText('No answer, trying again');
    await expect.poll(() => steps.length, { timeout: 20_000 }).toBe(11);
    expect(steps[1]!.prompt).toContain('Your last reply had no tag');

    // The tab is closed in the middle; the task goes on without a click,
    // although another page is open.
    hold = false;
    const interrupted = steps.length;
    await page.goto('/#overview');
    await page.reload();
    release();
    await expect
      .poll(() => steps.length, { timeout: 30_000 })
      .toBe(replies.length);
    expect(steps[interrupted]!.prompt).toContain('You were interrupted');
    expect(steps[interrupted]!.prompt).toContain('Write a glacier thesis');

    // The page opens with that task, asked only once.
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(log).toContainText('All chapters are written.');
    await expect(log.locator('.course-learn-message.user')).toHaveCount(1);
    await expect(
      page.getByRole('button', { name: 'Continue', exact: true }),
    ).toHaveCount(0);
    // Finished work is not started again.
    await page.reload();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await page.getByRole('button', { name: 'To the assistant' }).click();
    await page
      .getByLabel('Your question')
      .fill('What is in my glacier thesis?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('It says ions.')).toBeVisible();
    const { library } = asked[0]!;
    expect(library.excerpts).toContain('Cells crack');
    expect(library.researches).toHaveLength(1);
    await page.getByText('Course documents', { exact: true }).click();
    await expect(
      page.getByText('External agent: Write a glacier thesis'),
    ).toBeVisible();
    expect(steps).toHaveLength(replies.length);
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});

test('messages sent while an answer is coming change it, in both agents', async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const asked: { context: { added?: string[]; unsent?: string } }[] = [];
    let release = () => {};
    const held = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      const count = asked.push(route.request().postDataJSON());
      if (count !== 2) await held();
      return route.fulfill({
        json: { answer: `Answer ${count}.`, proposals: [] },
      });
    });
    const prompts: string[] = [];
    await page.route('**/api/assistant/external', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({
          json: { local: 'local', models: [], credit: null },
        });
      const count = prompts.push(route.request().postDataJSON().prompt);
      if (count === 1) await held();
      const event = {
        choices: [
          {
            delta: { content: `Report ${count}.<done/>` },
            finish_reason: 'stop',
          },
        ],
      };
      return route.fulfill({
        contentType: 'text/event-stream',
        body: `data: ${JSON.stringify(event)}\n\n`,
      });
    });
    await openAssistant(page);
    const input = page.getByLabel('Your question');
    const log = page.getByRole('log');
    const waiting = log.getByText('It reads this at its next step.');
    const add = page.getByRole('button', { name: 'Send while it works' });

    await input.fill('Plan my week');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect.poll(() => asked.length).toBe(1);
    await input.fill('Keep Friday free');
    await add.click();
    await expect(log.getByText('Keep Friday free')).toBeVisible();
    await expect(waiting).toBeVisible();
    await expect(input).toHaveValue('');
    await page.screenshot({ path: testInfo.outputPath('added.png') });
    release();
    await expect(log).toContainText('Answer 2.');
    await expect(log).not.toContainText('Answer 1.');
    expect(asked[1]!.context).toMatchObject({
      added: ['Keep Friday free'],
      unsent: 'Answer 1.',
    });

    // Stop hands everything back.
    await input.fill('Third');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect.poll(() => asked.length).toBe(3);
    await page.getByRole('button', { name: 'Stop generating' }).click();
    await expect(input).toHaveValue('Third');
    release();

    await page.getByRole('button', { name: 'External agent' }).click();
    await input.fill('Write a report');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect.poll(() => prompts.length).toBe(1);
    await input.fill('Only about Europe');
    await add.click();
    await expect(waiting).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('added-external.png') });
    release();
    await expect(log).toContainText('Report 2.');
    await expect(log).toContainText('Only about Europe');
    expect(prompts[1]).toContain('New from the user');
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});

test('enlarging the preprompt does not close the settings', async ({
  context,
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Phones have no handle to drag.');
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await page.route('**/api/assistant', (route) =>
      route.fulfill({ json: { available: true } }),
    );
    await openAssistant(page);
    await page.getByRole('button', { name: 'Assistant settings' }).click();
    const dialog = page.getByRole('dialog');
    const field = dialog.locator('textarea').first();
    await field.scrollIntoViewIfNeeded();
    const before = (await field.boundingBox())!;
    const frame = (await dialog.boundingBox())!;
    const corner = {
      x: before.x + before.width - 4,
      y: before.y + before.height - 4,
    };
    await page.mouse.move(corner.x, corner.y);
    await page.mouse.down();
    await page.mouse.move(corner.x + 20, corner.y + 60, { steps: 5 });
    await page.mouse.move(frame.x + frame.width + 60, corner.y + 90, {
      steps: 5,
    });
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    expect((await field.boundingBox())!.height).toBeGreaterThan(before.height);
    // Selecting text may end beside the dialog as well.
    await field.fill('Answer briefly');
    await field.hover();
    await page.mouse.down();
    await page.mouse.move(frame.x - 40, corner.y, { steps: 5 });
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    // A click beside it still closes it.
    await page.mouse.click(frame.x - 40, corner.y);
    await expect(dialog).toHaveCount(0);
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});

test('a whole mail can be sent, is still known afterwards, and is never cut off', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const asked: {
      task: string;
      context: { history?: { question: string }[] };
    }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      const count = asked.push(route.request().postDataJSON());
      return route.fulfill({
        json: { answer: `Answer ${count}.`, proposals: [] },
      });
    });
    await openAssistant(page);
    const input = page.getByLabel('Your question');
    const send = page.getByRole('button', { name: 'Send question' });
    const mail = `${'Dear Kim, a line of the mail.\n'.repeat(450)}Yours, Sam`;
    expect(mail.length).toBeGreaterThan(13_000);
    await input.fill(mail);
    await send.click();
    await expect(page.getByText('Answer 1.')).toBeVisible();
    expect(asked[0]!.task).toBe(mail);
    await input.fill('Write a reply');
    await send.click();
    await expect(page.getByText('Answer 2.')).toBeVisible();
    expect(asked[1]!.context.history![0]!.question).toBe(mail);

    await input.fill('x'.repeat(20_001));
    await expect(page.getByRole('alert')).toContainText('20,001 characters');
    await expect(send).toBeDisabled();
    await expect(input).toHaveValue('x'.repeat(20_001));
    await input.fill('x'.repeat(20_000));
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(send).toBeEnabled();
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});

test('the assistant keeps linked notes that every later chat can use', async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const asked: {
      context: { knowledge: { total: number; notes: { text: string }[] } };
    }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      const count = asked.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          ...{ answer: `Answer ${count}.`, proposals: [] },
          ...(count === 1 && {
            notes: [
              { title: 'Grant for own projects', text: 'Pays for six months.' },
              {
                title: 'Chair for algorithms',
                text: 'Supervises own projects.',
                links: [
                  { to: 'Grant for own projects', why: 'can recommend you' },
                ],
              },
            ],
          }),
        },
      });
    });
    await openAssistant(page);
    const input = page.getByLabel('Your question');
    await input.fill('Research chances for me');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Answer 1.')).toBeVisible();
    expect(asked[0]!.context.knowledge.total).toBe(0);

    await page.getByRole('button', { name: 'Knowledge', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('2 notes')).toBeVisible();
    await dialog.getByRole('button', { name: 'Chair for algorithms' }).click();
    await page.screenshot({ path: testInfo.outputPath('knowledge.png') });
    await dialog
      .getByRole('button', { name: /^Grant for own projects.*recommend/ })
      .click();
    // The link is seen from its other end as well.
    await expect(
      dialog.getByRole('button', { name: /^Chair for algorithms/ }),
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();

    // Another chat gets the note that fits, with its neighbour.
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await input.fill('Who pays a grant?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Answer 2.')).toBeVisible();
    expect(asked[1]!.context.knowledge.total).toBe(2);
    expect(asked[1]!.context.knowledge.notes[0]!.text).toContain(
      '← Chair for algorithms',
    );
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});

test('the assistant asks while it works and uses the answer without waiting for it', async ({
  context,
  page,
}) => {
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
        'Fixture',
        'a'.repeat(32),
        'fixture-token-hash',
        '2099-01-01T00:00:00Z',
      ],
    );
    await page.addInitScript(() => {
      Object.assign(window, {
        chrome: {
          runtime: {
            sendMessage: async (
              _id: string,
              request: { kind?: string; nonce: string },
            ) =>
              request.kind === 'back-on-track/web-search'
                ? {
                    ...{ version: 1, nonce: request.nonce, ok: true },
                    results: [
                      {
                        title: 'Jobs',
                        url: 'https://jobs.example.org/',
                        text: 'Many jobs.',
                      },
                    ],
                  }
                : null,
          },
        },
      });
    });
    const asked: {
      context: {
        added?: string[];
        questions: { question: string; answer: string | null }[];
      };
    }[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      const count = asked.push(route.request().postDataJSON());
      if (count === 2) await held;
      return route.fulfill({
        json: {
          ...{ answer: `Answer ${count}.`, proposals: [] },
          ...(count === 1 && {
            search: 'jobs',
            questions: ['Which city do you prefer?'],
          }),
        },
      });
    });
    await openAssistant(page);
    await page.getByLabel('Your question').fill('Find jobs for me');
    await page.getByRole('button', { name: 'Send question' }).click();
    // It asked, and is at work on the next step already.
    const field = page.getByLabel('Answer: Which city do you prefer?');
    await expect(field).toBeEnabled();
    await expect.poll(() => asked.length).toBe(2);
    await field.fill('Hamburg');
    await page.getByRole('button', { name: 'Answer', exact: true }).click();
    release();
    await expect(page.getByText('Answer 3.')).toBeVisible();
    expect(asked[2]!.context.added![0]).toContain('Hamburg');
    // The question stays with the answer, once.
    await expect(
      page.getByText('Which city do you prefer?', { exact: true }),
    ).toHaveCount(1);
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});
