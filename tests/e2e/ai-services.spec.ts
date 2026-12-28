import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { openPage } from './navigation';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';
import { connectBrowser, seedWorkspace } from './workspace-browser';

const password = 'E2E encryption passphrase 2026';

test('keeps AI keys in the vault and lets every chat pick Privatemode', async ({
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

    await openPage(page, 'Assistant');
    const model = page.getByLabel('Model:');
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
