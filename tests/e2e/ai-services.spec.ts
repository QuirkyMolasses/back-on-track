import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { openPage } from './navigation';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';
import { connectBrowser, seedWorkspace } from './workspace-browser';

const password = 'E2E encryption passphrase 2026';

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
    ).toBeVisible();

    const services = page.getByRole('region', { name: 'AI services' });
    const kit = services.getByRole('form', { name: 'KIT KI-Toolbox' });
    await kit.getByLabel('Address').fill('https://evil.example/v1');
    await kit.getByLabel('API key').fill('kit-key-fixture');
    await kit.getByLabel('Model for the assistant').fill('kit-model');
    await kit.getByRole('button', { name: 'Save' }).click();
    await expect(services.getByRole('alert')).toBeVisible();
    await kit
      .getByLabel('Address')
      .fill('https://ki-toolbox.scc.kit.edu/api/v1');
    await kit.getByRole('button', { name: 'Save' }).click();
    await expect(kit.getByText('A key is saved.')).toBeVisible();
    // The saved key is never shown again, and an empty field keeps it.
    await expect(kit.getByLabel('API key')).toHaveValue('');
    const sealed = services.getByRole('form', { name: /^Privatemode/ });
    await sealed.getByLabel('API key').fill('sealed-key-fixture');
    await sealed.getByRole('button', { name: 'Save' }).click();
    await expect(
      sealed.getByRole('button', { name: 'Check connection' }),
    ).toBeVisible();

    const own = services.getByRole('form', { name: 'Your own API' });
    await own.getByLabel('Name').fill('Acme');
    await own.getByLabel('Address').fill('https://api.acme.example/v1');
    await own.getByLabel('API key').fill('own-key-fixture');
    await own.getByLabel('Models (').fill('big-1, big-2');
    await own.getByLabel('Its models can read photos').check();
    await own.getByRole('button', { name: 'Save' }).click();
    await expect(own.getByText('A key is saved.')).toBeVisible();
    await expect(own.getByLabel('Models (')).toHaveValue('big-1, big-2');
    await own.screenshot({ path: testInfo.outputPath('own.png') });
    // Its key does not go to another address.
    await own.getByLabel('Address').fill('https://evil.example/v1');
    await own.getByRole('button', { name: 'Save' }).click();
    await expect(services.getByRole('alert')).toBeVisible();

    await openPage(page, 'Assistant');
    const model = page.getByLabel('Model:');
    await expect(
      model.locator('optgroup[label="Acme"] option').first(),
    ).toHaveText('big-1');
    await model.selectOption('glm-latest');
    const message = page.getByLabel('Your question');
    await message.fill('Hello');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Understood.')).toBeVisible();
    expect(asked.at(-1)!.model).toBe('glm-latest');
    await model.selectOption('');
    await message.fill('And now?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Understood.')).toHaveCount(2);
    expect(asked.at(-1)).not.toHaveProperty('model');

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
                ...{ answer: 'I split it.', model: 'glm-latest' },
                subagents: Array.from({ length: 14 }, (_, index) => ({
                  title: `Chapter ${index + 1}`,
                  task: `Read chapter ${index + 1}`,
                  ...(!index && { model: 'gpt-oss-120b' }),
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
    await expect(model.locator('option[value="glm-flash-latest"]')).toHaveCount(
      1,
    );
    await most('glm-flash-latest').selectOption('off');
    await expect(model.locator('option[value="glm-flash-latest"]')).toHaveCount(
      0,
    );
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
    expect(sent.at(-1)).toMatchObject({ model: 'glm-latest', effort: 'low' });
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
    await model.selectOption('glm-latest');
    await message.fill('How long is it?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('It is long.')).toBeVisible();
    expect(mixed.map((request) => request.model)).toEqual([
      ...['glm-latest', 'alias.simple-local', 'glm-latest'],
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
