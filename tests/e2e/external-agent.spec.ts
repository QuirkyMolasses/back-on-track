import { expect, test, type Page } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { fixtureCourse } from '../helpers';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

/** Sets up the encrypted account and opens the assistant. */
async function openAssistant(page: Page, kit = false) {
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
  if (kit) {
    // Models of other companies come with KIT's entry.
    const added = page.getByRole('form', { name: 'Add an API' });
    await added
      .getByLabel('Address')
      .fill('https://ki-toolbox.scc.kit.edu/api/v1');
    await added.getByLabel('API key').fill('kit-key-fixture');
    await added.getByRole('button', { name: 'Save' }).click();
    const saved = page.getByRole('form', { name: 'KIT KI-Toolbox' });
    await expect(saved.getByRole('button', { name: 'Save' })).toBeEnabled();
  }
  await page.getByRole('button', { name: 'Assistant', exact: true }).click();
}

type Sent = {
  model?: string;
  instructions: string;
  context: {
    models?: { current: string };
    contents?: { id: string; title: string }[];
    writing?: { sections: { title: string }[] };
    opened?: { title: string }[];
    memory: { notes: unknown[] };
    memoryPlaces: { places: { id: string }[] };
    brief?: { goal: string };
  };
};

test('the external agent is a chat like the others with its own memory and paid models', async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    workspace.courses = [fixtureCourse({ name: 'Secret course name' })];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await page.route('**/api/assistant/external', (route) =>
      route.fulfill({
        json: {
          local: 'alias.complex-local',
          models: [{ id: 'alias.complex-claude', input: 4.4, output: 22 }],
          credit: null,
        },
      }),
    );
    // What this browser counted before.
    await page.addInitScript((account) => {
      const key = `back-on-track:usage:${account}`;
      if (localStorage.getItem(key)) return;
      const now = new Date().toISOString();
      localStorage.setItem(
        key,
        JSON.stringify({
          ...{ id: crypto.randomUUID(), month: now.slice(0, 7) },
          updatedAt: now,
          days: {
            [now.slice(8, 10)]: {
              ...{ tokens: 39_000_000, requests: 412, cost: 1.25 },
            },
          },
        }),
      );
    }, fixtureAccount);
    const sent: Sent[] = [];
    const replies = [
      {
        answer: 'I start with the outline.',
        documentTitle: 'Battery thesis',
        sections: [{ title: '1 Introduction', markdown: 'Solid electrolytes' }],
        notes: [{ title: 'Cells crack', text: 'Under pressure.' }],
      },
      null, // the paid model is refused
      {
        answer: 'More.',
        sections: [
          { title: '1 Introduction', markdown: 'matter.', append: true },
        ],
      },
      { answer: 'The thesis **is ready**.' },
      { answer: 'Second answer.' },
      { answer: 'Private answer.' },
    ];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      const reply = replies[sent.push(route.request().postDataJSON()) - 1];
      return reply
        ? route.fulfill({ json: { ...reply } })
        : route.fulfill({
            status: 402,
            json: {
              error: 'The credit for external models is used up or not set up.',
            },
          });
    });
    await openAssistant(page, true);
    await page.getByRole('button', { name: 'External agent' }).click();
    const status = page.locator('.external-status');
    await expect(status).toContainText('$3.75 of $5.00 left');
    const model = status.getByLabel('Model');
    await expect(model).toHaveValue('');
    await expect(status).not.toContainText('took over');
    await model.selectOption('alias.complex-claude');
    const input = page.getByLabel('Your question');
    const send = page.getByRole('button', { name: 'Send question' });
    await input.fill('Write a battery thesis');
    await send.click();
    const log = page.getByRole('log');
    await expect(log).toContainText('The thesis is ready.');
    const document = page.getByRole('region', { name: 'Battery thesis' });
    await expect(document).toContainText('Solid electrolytes matter.');
    expect(sent.map(({ model }) => model)).toEqual([
      'alias.complex-claude',
      'alias.complex-claude',
      'alias.complex-local',
      'alias.complex-local',
    ]);
    expect(sent[0]!.instructions).toContain('independent senior researcher');
    expect(sent[3]!.context.writing!.sections).toMatchObject([
      { title: '1 Introduction' },
    ]);
    expect(JSON.stringify(sent[3]!.context.contents)).toContain('Cells crack');
    // The user is told what became of the picked model.
    await expect(status).toContainText('Another model took over');
    await expect(model).toHaveValue('alias.complex-claude');
    // Nothing of the account reaches it, not even names of places.
    expect(JSON.stringify(sent)).not.toContain('Secret course name');
    expect(sent[0]!.context.memoryPlaces.places.map(({ id }) => id)).toEqual([
      'external',
    ]);
    await page.screenshot({
      path: testInfo.outputPath('external-agent.png'),
      fullPage: true,
    });

    // Its instructions are its own and can be changed.
    await page.getByRole('button', { name: 'Assistant settings' }).click();
    const settings = page.getByRole('dialog');
    await expect(page.locator('.fair-use-warning')).toContainText('78 %');
    await expect(settings.locator('.fair-use')).toContainText('39M / 50M');
    await expect(settings.locator('.fair-use')).toContainText(
      // $1.25 from before and what the picked model's answer cost.
      /\$1\.(2[6-9]|3\d) \/ \$5\.00/,
    );
    await settings.getByLabel(/according to MyLiteLLM/).fill('2.40');
    await settings
      .getByRole('button', { name: 'Save', exact: true })
      .first()
      .click();
    await expect(settings.locator('.fair-use')).toContainText('$2.40 / $5.00');
    await page.screenshot({ path: testInfo.outputPath('usage.png') });
    const preprompt = settings.getByLabel('Preprompt', { exact: true });
    await expect(preprompt).toHaveValue(/Take the lead/);
    await preprompt.fill('Only write haiku.');
    await settings.getByRole('button', { name: 'Save preprompt' }).click();
    await expect(
      settings.getByRole('button', { name: 'Restore the original' }),
    ).toBeVisible();
    await settings.getByRole('button', { name: 'Close' }).click();
    await page
      .getByRole('button', { name: 'New chat', exact: true })
      .first()
      .click();
    await input.fill('Another topic');
    await send.click();
    await expect(log).toContainText('Second answer.');
    expect(sent[4]!.instructions).toBe('Only write haiku.');
    expect(sent[4]!.model).toBe('alias.complex-claude');

    // The assistant has other chats, other notes and no paid models.
    await page.getByRole('button', { name: 'To the assistant' }).click();
    await expect(page.getByText('Write a battery thesis')).toHaveCount(0);
    await expect(status).not.toContainText('credit');
    await expect(model.locator('option[value$="-claude"]')).toHaveCount(0);
    await input.fill('Say something');
    await send.click();
    await expect(log).toContainText('Private answer.');
    expect(sent[5]!.model).toBe('alias.complex-local');
    expect(JSON.stringify(sent[5]!.context.memory)).not.toContain(
      'Cells crack',
    );
    expect(sent[5]!.instructions).not.toContain('haiku');
    await page.getByRole('button', { name: 'External agent' }).click();
    const list = page.getByRole('button', { name: 'Show chats' });
    if (await list.isVisible()) await list.click();
    await expect(page.getByText('Say something')).toHaveCount(0);
    await page.getByRole('button', { name: /^Write a battery thesis/ }).click();
    await expect(document).toContainText('Solid electrolytes matter.');
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});

test('interrupted work goes on by itself, and the assistant reads what came of it', async ({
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
    await page.route('**/api/assistant/external', (route) =>
      route.fulfill({
        json: { local: 'local-model', models: [], credit: null },
      }),
    );
    const sent: (Sent & { task: string })[] = [];
    let hold = true;
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      const count = sent.push(route.request().postDataJSON());
      // The tab is closed while this one is on its way.
      if (hold && count === 2) return;
      const written = sent.at(-1)!.context.writing?.sections.length ?? 0;
      const first = count === 1;
      return route.fulfill({
        json: {
          ...(sent.at(-1)!.task.includes('What is in')
            ? { answer: 'It says ions.' }
            : first || written < 2
              ? {
                  answer: 'Writing.',
                  sections: [
                    {
                      title: first ? '1 Introduction' : '2 Method',
                      markdown: first ? 'Glacier ions' : 'Radar',
                    },
                  ],
                  brief: { goal: 'A glacier thesis', known: [], next: ['2'] },
                }
              : { answer: 'All chapters are written.' }),
        },
      });
    });
    await openAssistant(page);
    await page.getByRole('button', { name: 'External agent' }).click();
    await page.getByLabel('Your question').fill('Write a glacier thesis');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect.poll(() => sent.length, { timeout: 20_000 }).toBe(2);
    // What a browser does before it may end a page.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(3_000);
    hold = false;
    // Another page is open, and nobody clicks anything.
    await page.goto('/#overview');
    await page.reload();
    await expect
      .poll(() => sent.length, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(4);
    expect(sent[2]!.task).toBe('Write a glacier thesis');
    expect(sent[2]!.context.writing!.sections).toMatchObject([
      { title: '1 Introduction' },
    ]);
    expect(sent[2]!.context.brief!.goal).toBe('A glacier thesis');

    // The page opens with that task, asked only once and finished.
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const log = page.getByRole('log');
    await expect(log).toContainText('All chapters are written.');
    await expect(log).toContainText('Glacier ions');
    await expect(log).toContainText('Radar');
    await expect(log.locator('.course-learn-message.user')).toHaveCount(1);
    const done = sent.length;
    await page.waitForTimeout(1_500);
    await page.reload();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await page.getByRole('button', { name: 'To the assistant' }).click();
    await page
      .getByLabel('Your question')
      .fill('What is in my glacier thesis?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('It says ions.')).toBeVisible();
    // Finished work was not started again.
    expect(sent).toHaveLength(done + 1);
    // The research is listed by its parts, to be opened.
    const listed = sent
      .at(-1)!
      .context.contents!.filter(({ id }) => id.startsWith('research:'))
      .map(({ title }) => title);
    expect(listed).toEqual([
      expect.stringContaining('1 Introduction'),
      expect.stringContaining('2 Method'),
      expect.stringContaining('answers'),
    ]);
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});

test('without the AI service the work waits, survives a reload and goes on with all it had', async ({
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
    const sent: Sent[] = [];
    let down = false;
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      if (down)
        return route.fulfill({
          status: 503,
          json: { error: 'The assistant service denied access.' },
        });
      sent.push(route.request().postDataJSON());
      down = sent.length === 2;
      return route.fulfill({
        json: [
          {
            answer: 'Noted.',
            notes: [{ title: 'Studies physics', text: 'In Karlsruhe.' }],
          },
          { answer: 'Looking.', open: ['find:physics'] },
        ][sent.length - 1] ?? { answer: 'Here is the result.' },
      });
    });
    await openAssistant(page);
    await page.getByLabel('Your question').fill('I study physics');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Noted.')).toBeVisible();
    await page.getByLabel('Your question').fill('Look into my notes');
    await page.getByRole('button', { name: 'Send question' }).click();
    const waiting = page.getByText(/^The AI service cannot be used right now/);
    await expect(waiting).toContainText('denied access');
    await page.screenshot({ path: test.info().outputPath('waiting.png') });
    // Written while nothing can be read.
    await page.getByLabel('Your question').fill('Only the short version');
    await page.getByRole('button', { name: 'Send while it works' }).click();
    await page.waitForTimeout(1_000);

    await page.reload();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(waiting).toBeVisible({ timeout: 20_000 });
    expect(sent).toHaveLength(2);
    down = false;
    await expect(page.getByText('Here is the result.')).toBeVisible({
      timeout: 20_000,
    });
    expect(sent).toHaveLength(3);
    expect(JSON.stringify(sent[2])).toContain('Only the short version');
    expect(sent[2]!.context.opened).toMatchObject([
      { title: 'Found for "physics"' },
    ]);
    await expect(waiting).toHaveCount(0);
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
      if ([1, 3, 4].includes(count)) await held();
      return route.fulfill({
        json: { answer: `Answer ${count}.` },
      });
    });
    await page.route('**/api/assistant/external', (route) =>
      route.fulfill({ json: { local: 'local', models: [], credit: null } }),
    );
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
    await expect.poll(() => asked.length).toBe(4);
    await input.fill('Only about Europe');
    await add.click();
    await expect(waiting).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('added-external.png') });
    release();
    await expect(log).toContainText('Answer 5.');
    await expect(log).toContainText('Only about Europe');
    expect(asked[4]!.context.added).toEqual(['Only about Europe']);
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
        json: { answer: `Answer ${count}.` },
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
      context: {
        contents?: { title: string }[];
        memory: { notes: { text: string }[] };
      };
    }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      const count = asked.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          ...{ answer: `Answer ${count}.` },
          ...(count === 1 && {
            notes: [
              { title: 'Grant for own projects', text: 'Pays for six months.' },
              {
                title: 'Chair for algorithms',
                text: 'Supervises own projects.',
                links: [
                  {
                    ...{ to: 'Grant for own projects', relation: 'supports' },
                    why: 'can recommend you',
                  },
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
    expect(asked[0]!.context.memory.notes).toEqual([]);

    await page.getByRole('button', { name: 'Memory', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('4 notes')).toBeVisible();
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
    expect(JSON.stringify(asked[1]!.context.contents)).toContain(
      'Chair for algorithms',
    );
    expect(asked[1]!.context.memory.notes[0]!.text).toContain(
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
          ...{ answer: `Answer ${count}.` },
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
    // Answered, the question is gone.
    await expect(
      page.getByText('Which city do you prefer?', { exact: true }),
    ).toHaveCount(0);
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});

test('work the user wants to end themselves goes on until Stop, which keeps the report', async ({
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
    let count = 0;
    let slow = false;
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      count++;
      if (slow) await new Promise((resolve) => setTimeout(resolve, 60_000));
      return route.fulfill({
        json: { answer: `Report ${count}.` },
      });
    });
    await openAssistant(page);
    const input = page.getByLabel('Your question');
    await input.fill('Gather useful things until I stop you');
    await page.getByRole('button', { name: 'Send question' }).click();
    // Every reply looks like the end, and still it goes on.
    await expect.poll(() => count).toBeGreaterThanOrEqual(4);
    await expect(
      page.getByText('It works until you press Stop.'),
    ).toBeVisible();
    slow = true;
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Stop generating' }).click();
    // The report stays, although a request is still on its way.
    await expect(
      page.locator('.assistant-reply').getByText(/^Report \d+\.$/),
    ).toBeVisible();
    await expect(input).toHaveValue('');
    await expect(page.getByText('It works until you press Stop.')).toHaveCount(
      0,
    );
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});
