import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { openPage } from './navigation';
import { openVault } from './vault';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';
import { connectBrowser, seedWorkspace } from './workspace-browser';

test('keeps AI keys in the vault and lets every chat pick Privatemode', async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const asked: { model?: string }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ status: 503, json: {} });
      asked.push(route.request().postDataJSON() as { model?: string });
      await route.fulfill({ json: { answer: 'Understood.' } });
    });
    await openVault(page);

    const services = page.getByRole('region', { name: 'AI services' });
    // There is one form for every API; KIT's is known by its address.
    const added = services.getByRole('form', { name: 'Add an API' });
    await added.getByLabel('Address').fill('http://evil.example/v1');
    await added.getByLabel('API key').fill('kit-key-fixture');
    await added.getByRole('button', { name: 'Save' }).click();
    await expect(added.getByRole('alert')).toContainText('Check the address');
    await added
      .getByLabel('Address')
      .fill('https://ki-toolbox.scc.kit.edu/api/v1');
    // What is entered here answers in every chat, so no other company may run it.
    await added.getByText('More settings').click();
    await added.getByLabel('Models (').fill('alias.complex-gpt');
    await added.getByRole('button', { name: 'Save' }).click();
    await expect(added.getByRole('alert')).toContainText(
      '“alias.complex-gpt” is run by another company',
    );
    await added.getByLabel('Models (').fill('kit-model');
    await added.getByRole('button', { name: 'Save' }).click();
    const kit = services.getByRole('form', { name: 'KIT KI-Toolbox' });
    await expect(kit.getByText('A key is saved.')).toBeVisible();
    await expect(kit.getByRole('button', { name: 'Save' })).toBeEnabled();
    // The saved key is never shown again, and an empty field keeps it.
    await expect(kit.getByLabel('API key')).toHaveValue('');
    await expect(added).toHaveCount(0);

    // KIT's limits count per person, so there is no second one.
    const add = services.getByRole('button', { name: 'Add an API' });
    await add.click();
    await added
      .getByLabel('Address')
      .fill('https://ki-toolbox.scc.kit.edu/api/v1');
    await added.getByLabel('API key').fill('other-key-fixture');
    await added.getByRole('button', { name: 'Save' }).click();
    await expect(added.getByRole('alert')).toContainText('already in the list');
    // Only an address and key; where it cannot be reached, names can be typed.
    await added.getByLabel('Address').fill('https://api.acme.example/v1');
    await added.getByLabel('API key').fill('own-key-fixture');
    await added.getByRole('button', { name: 'Save' }).click();
    let own = services.getByRole('form', { name: 'api.acme.example' });
    await expect(own.getByText('A key is saved.')).toBeVisible();
    await expect(services.getByRole('alert')).toContainText('Saved in your');
    await expect(own.getByLabel('Name')).toHaveValue('api.acme.example');
    await own.getByLabel('Name').fill('Acme');
    await own.getByLabel('Models (').fill('big-1, big-2');
    await own.getByLabel('Its models can read photos').check();
    await own.getByRole('button', { name: 'Save' }).click();
    own = services.getByRole('form', { name: 'Acme' });
    const models = own.getByRole('group', { name: /models are on/ });
    await expect(models).toHaveAccessibleName('2 of 2 models are on');
    await models.getByRole('checkbox', { name: /^big-2/ }).uncheck();
    await expect(models).toHaveAccessibleName('1 of 2 models are on');
    // What is off is no choice above a chat, also after saving again.
    await own.getByRole('button', { name: 'Save' }).click();
    await expect(own.getByRole('button', { name: 'Save' })).toBeEnabled();
    await expect(models).toHaveAccessibleName('1 of 2 models are on');
    // Any number of them, also two at the same place.
    for (const key of ['second-key-fixture', 'third-key-fixture']) {
      await add.click();
      await added.getByLabel('Address').fill('https://second.example/v1');
      await added.getByLabel('API key').fill(key);
      await added.getByText('More settings').click();
      await added.getByLabel('Models (').fill('big-1');
      await added.getByRole('button', { name: 'Save' }).click();
      await expect(added).toHaveCount(0);
      await expect(add).toBeEnabled();
    }
    await expect(services.locator('.ai-service > summary')).toHaveText([
      /^KIT KI-Toolbox/,
      /^Acme/,
      /^second\.example second/,
      /^second\.example 2/,
    ]);
    await services.screenshot({ path: testInfo.outputPath('own.png') });
    const third = services.getByRole('form', { name: 'second.example 2' });
    await third.getByRole('button', { name: 'Remove API' }).click();
    await expect(third).toHaveCount(0);
    await services
      .locator('.ai-service > summary', { hasText: 'Acme' })
      .click();
    // Its key does not go to another address.
    await own.getByLabel('Address').fill('https://evil.example/v1');
    await own.getByRole('button', { name: 'Save' }).click();
    await expect(services.getByRole('alert')).toBeVisible();

    await openPage(page, 'Assistant');
    const model = page.getByLabel('Model:');
    await expect(
      model.locator('optgroup[label="Acme"] option').first(),
    ).toHaveText('big-1');
    await expect(model.locator('option[value="own:big-2"]')).toHaveCount(0);
    await expect(
      model.locator('optgroup[label="second.example"] option'),
    ).toHaveText(['big-1']);
    // Privatemode is such a service too, asked in its own way.
    await page.route('https://api.privatemode.ai/**', (route) => route.abort());
    await page.route('https://cdn.confidential.cloud/**', (route) =>
      route.abort(),
    );
    await openPage(page, 'Settings');
    await services
      .locator('.ai-service > summary', { hasText: 'Acme' })
      .click();
    await own.getByLabel('Address').fill('https://api.privatemode.ai/v1');
    await own.getByLabel('API key').fill('sealed-key-fixture');
    await own.getByLabel('Name').fill('');
    await own
      .getByLabel('Models (')
      .fill('glm-latest, glm-flash-latest, gpt-oss-120b');
    await own.getByRole('button', { name: 'Save' }).click();
    own = services.getByRole('form', { name: 'Privatemode' });
    await expect(own.getByLabel('Name')).toHaveValue('Privatemode');
    await expect(
      own.getByRole('group', { name: '3 of 3 models are on' }),
    ).toBeVisible();
    await openPage(page, 'Assistant');
    await model.selectOption('own:glm-latest');
    const message = page.getByLabel('Your question');
    await message.fill('Hello');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Understood.')).toBeVisible();
    expect(asked.at(-1)!.model).toBe('own:glm-latest');
    await model.selectOption('');
    await message.fill('And now?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Understood.')).toHaveCount(2);
    expect(asked.at(-1)!.model).toBe('kit-model');

    // The agent changes the model and sends out subagents; both are shown.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.unroute('**/api/assistant{,/agent}');
    const sent: { model?: string; effort?: string; task: string }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ status: 503, json: {} });
      const request = route.request().postDataJSON() as (typeof sent)[number];
      sent.push(request);
      const helper = /Read chapter (\d+)/.exec(request.task)?.[1];
      if (helper) await held;
      await route.fulfill({
        json: helper
          ? { answer: `Chapter ${helper} is read.` }
          : sent.length === 1
            ? {
                ...{ answer: 'I split it.', model: 'own:glm-latest' },
                subagents: Array.from({ length: 14 }, (_, index) => ({
                  title: `Chapter ${index + 1}`,
                  task: `Read chapter ${index + 1}`,
                  ...(!index && { model: 'own:gpt-oss-120b' }),
                })),
              }
            : { answer: 'The whole book is read.' },
      });
    });
    // The user decides how long each model may think at most.
    await page.getByRole('button', { name: /^Max\. effort/ }).click();
    const most = (name: string) => page.getByLabel(`Max. effort · ${name}`);
    await most('glm-latest').selectOption('low');
    await expect(most('glm-latest').locator('option')).toHaveCount(4);
    await most('kit-model').selectOption('medium');
    // One that is off cannot be picked; the one in use cannot be turned off.
    await expect(
      model.locator('option[value="own:glm-flash-latest"]'),
    ).toHaveCount(1);
    await most('glm-flash-latest').selectOption('off');
    await expect(
      model.locator('option[value="own:glm-flash-latest"]'),
    ).toHaveCount(0);
    await expect(
      most('kit-model').locator('option[value="off"]'),
    ).toHaveAttribute('disabled');
    await page.screenshot({ path: testInfo.outputPath('effort.png') });
    await page.getByRole('button', { name: 'Max. effort: medium' }).click();
    await message.fill('Read the book');
    await page.getByRole('button', { name: 'Send question' }).click();
    const work = page.getByRole('region', { name: 'At work now' });
    await expect(work).toContainText('Subagents at work: 12 · 2 waiting');
    await expect(work.getByRole('listitem').first()).toContainText(
      'at work · gpt-oss-120b (Privatemode)',
    );
    await expect(page.locator('.external-status')).toContainText(
      'At work: glm-latest (Privatemode) · Effort: lowSubagents at work: 12 · 2 waiting',
    );
    await page.screenshot({ path: testInfo.outputPath('subagents.png') });
    release();
    await expect(page.getByText('The whole book is read.')).toBeVisible();
    await expect(work).toHaveCount(0);
    expect(sent).toHaveLength(16);
    expect(sent.at(-1)).toMatchObject({
      model: 'own:glm-latest',
      effort: 'low',
    });
    expect(sent[0]!.effort).toBe('medium');

    // From Privatemode, subagents may work with a small model of KIT.
    await page.unroute('**/api/assistant{,/agent}');
    const mixed: typeof sent = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ status: 503, json: {} });
      mixed.push(route.request().postDataJSON() as (typeof sent)[number]);
      await route.fulfill({
        json:
          mixed.length === 1
            ? {
                answer: 'One helps.',
                subagents: [
                  {
                    ...{ title: 'Count', task: 'Count the pages' },
                    model: 'alias.simple-local',
                  },
                ],
              }
            : { answer: mixed.length === 2 ? '300 pages.' : 'It is long.' },
      });
    });
    await model.selectOption('own:glm-latest');
    await message.fill('How long is it?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('It is long.')).toBeVisible();
    expect(mixed.map((request) => request.model)).toEqual([
      ...['own:glm-latest', 'alias.simple-local', 'own:glm-latest'],
    ]);

    // Everything the server stores is encrypted.
    const { rows } = await backend.db.query(
      'select header::text, payload::text from private_vaults',
    );
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('key-fixture');
  } finally {
    await backend.close();
  }
});

test('loads the models of the own API from its address and key alone', async ({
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
    // The phone app's part, as far as this needs it.
    await page.addInitScript(() => {
      const parts = new Map<string, string[]>();
      const list = [
        {
          id: 'maker/writer-large',
          description: 'Writes long texts in many languages.',
          architecture: {
            input_modalities: ['text', 'image'],
            output_modalities: ['text'],
          },
        },
        ...['fast-mini', 'text-embedding-3', 'super-coder'].map((id) => ({
          id,
        })),
        ...Array.from({ length: 80 }, (_, index) => ({ id: `extra-${index}` })),
      ];
      const nothing = () => {};
      Object.assign(window, {
        asked: [] as string[],
        BackOnTrackAndroid: {
          version: () => 17,
          notificationPermission: () => 'denied',
          ...{ requestNotificationPermission: nothing, notify: nothing },
          ...{ cancelNotification: nothing, keepAlive: nothing, rest: nothing },
          ...{ save: nothing, print: nothing, colors: nothing },
          stopAsking: nothing,
          ask(id: string, request: string) {
            (window as unknown as { asked: string[] }).asked.push(request);
            if (parts.size) list.push({ id: `brand-new-${parts.size}` });
            parts.set(id, [
              JSON.stringify({ status: 200, type: 'application/json' }),
              JSON.stringify({ data: btoa(JSON.stringify({ data: list })) }),
              JSON.stringify({ end: true }),
            ]);
            setTimeout(() =>
              dispatchEvent(new Event(`back-on-track:web-${id}`)),
            );
          },
          downloaded: (id: string) => parts.get(id)?.shift() ?? '',
        },
      });
    });
    await openVault(page);
    const services = page.getByRole('region', { name: 'AI services' });
    const added = services.getByRole('form', { name: 'Add an API' });
    await added.getByLabel('Address').fill('https://api.acme.example/v1');
    await added.getByLabel('API key').fill('own-key-fixture');
    await added.getByRole('button', { name: 'Save' }).click();
    const own = services.getByRole('form', { name: 'api.acme.example' });
    await expect(services.getByRole('status')).toContainText(
      '84 models loaded.',
    );
    const asked = await page.evaluate(
      () => (window as unknown as { asked: string[] }).asked,
    );
    expect(asked).toHaveLength(1);
    expect(JSON.parse(asked[0]!)).toMatchObject({
      ...{ url: 'https://api.acme.example/v1/models', method: 'GET' },
    });

    const models = services.getByRole('group', { name: /models are on/ });
    await expect(models).toHaveAccessibleName('83 of 83 models are on');
    const row = (id: string) =>
      models.getByRole('listitem').filter({ hasText: id });
    await expect(row('maker/writer-large')).toContainText(
      'Writes long texts in many languages. · reads photos',
    );
    await expect(row('super-coder')).toContainText('Programming');
    await expect(row('text-embedding-3')).toContainText('not for chats');
    await expect(row('text-embedding-3').getByRole('checkbox')).toBeDisabled();
    await row('fast-mini').getByRole('checkbox').uncheck();
    await expect(models).toHaveAccessibleName('82 of 83 models are on');
    await models.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('list.png') });

    // Many switches on a slow line: saving answers at once and beside itself.
    await page.route('**/api/private-vault', async (route) => {
      if (route.request().method() !== 'GET')
        await new Promise((done) => setTimeout(done, 1_000));
      await route.fallback();
    });
    for (let index = 0; index < 8; index++)
      await row(`extra-7${index}`).getByRole('checkbox').uncheck();
    const save = own.getByRole('button', { name: 'Save' });
    await save.click();
    await expect(own.getByRole('status')).toBeInViewport();
    await expect(own.getByRole('status')).toContainText('models loaded.', {
      timeout: 12_000,
    });
    await expect(own.getByRole('status')).toBeInViewport();
    await expect(save).toBeEnabled();
    await expect(models).toHaveAccessibleName('75 of 84 models are on');
    await page.screenshot({ path: testInfo.outputPath('saved.png') });
    await page.unroute('**/api/private-vault');

    await own.getByRole('button', { name: 'Sync again' }).click();
    await expect(models).toHaveAccessibleName('76 of 85 models are on');
    await models.getByLabel('Search models').fill('fast');
    await expect(models.getByRole('listitem')).toHaveCount(1);
    await expect(row('fast-mini').getByRole('checkbox')).not.toBeChecked();

    await openPage(page, 'Assistant');
    const model = page.getByLabel('Model:');
    await expect(model.locator('option[value="own:brand-new-2"]')).toHaveCount(
      1,
    );
    for (const gone of ['fast-mini', 'text-embedding-3'])
      await expect(model.locator(`option[value="own:${gone}"]`)).toHaveCount(0);
  } finally {
    await backend.close();
  }
});

test('shows what there is when the work breaks off, and goes on from there', async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const asked: {
      context: { lastFailure?: string; writing?: { title: string } };
    }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ status: 503, json: {} });
      asked.push(route.request().postDataJSON() as (typeof asked)[number]);
      if (asked.length === 1)
        return route.fulfill({
          json: {
            answer: 'Two are confirmed, I check the third.',
            documentTitle: 'Tonight',
            sections: [{ title: 'Confirmed', markdown: 'Two venues.' }],
          },
        });
      if (asked.length === 2)
        return route.fulfill({
          status: 500,
          json: { error: 'The model gave up.' },
        });
      await route.fulfill({ json: { answer: 'All three are confirmed.' } });
    });
    await openVault(page);
    await openPage(page, 'Assistant');
    await page.getByLabel('Your question').fill('What is on tonight?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Not finished:')).toBeVisible();
    await expect(page.getByText(/The model gave up/).first()).toBeVisible();
    await expect(page.getByRole('region', { name: 'Tonight' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('unfinished.png') });
    await page.getByRole('button', { name: 'Ask again' }).last().click();
    await expect(page.getByText('All three are confirmed.')).toBeVisible();
    expect(asked).toHaveLength(3);
    expect(asked[2]!.context.lastFailure).toContain('The model gave up');
    expect(asked[2]!.context.writing!.title).toBe('Tonight');
  } finally {
    await backend.close();
  }
});

test('keeps a question that is still open within reach', async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const asked: { context: { questions?: object[] } }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ status: 503, json: {} });
      asked.push(route.request().postDataJSON() as (typeof asked)[number]);
      await route.fulfill({
        json:
          asked.length === 1
            ? { answer: 'First answer.', questions: ['Is 20 euros fine?'] }
            : { answer: `Answer number ${asked.length}.` },
      });
    });
    await openVault(page);
    await openPage(page, 'Assistant');
    const send = async (text: string) => {
      await page.getByLabel('Your question', { exact: true }).fill(text);
      await page.getByRole('button', { name: 'Send question' }).click();
    };
    const hint = page.getByText('1 open question for you');
    await send('What is on tonight?');
    await expect(page.getByText('First answer.')).toBeVisible();
    await expect(page.getByText('Is 20 euros fine?')).toBeVisible();
    // The last answer shows its question itself.
    await expect(hint).toHaveCount(0);
    await send('And tomorrow?');
    await expect(page.getByText('Answer number 2.')).toBeVisible();
    expect(asked[1]!.context.questions).toEqual([
      { question: 'Is 20 euros fine?', answer: null, open: true },
    ]);
    await hint.click();
    await page.screenshot({ path: testInfo.outputPath('open.png') });
    await page.getByLabel('Answer: Is 20 euros fine?').last().fill('Up to 25');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Answer number 3.')).toBeVisible();
    await expect(hint).toHaveCount(0);
  } finally {
    await backend.close();
  }
});
